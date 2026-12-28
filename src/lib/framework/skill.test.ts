import { describe, it, expect } from "vitest";
import {
  SkillStore,
  SkillLoadError,
  buildSystemPrompt,
  findSkillProblems,
  FRAMEWORK_PROMPT_SUFFIX,
  type SkillFs,
  type StepSkill,
} from "./skill";

function memoryFs(files: Record<string, string>): SkillFs & { files: Record<string, string> } {
  return {
    files,
    async readdir(dir) {
      const prefix = dir.endsWith("/") ? dir : dir + "/";
      const names = new Set<string>();
      for (const p of Object.keys(files)) {
        if (p.startsWith(prefix)) names.add(p.slice(prefix.length).split("/")[0]);
      }
      return [...names];
    },
    async readFile(path) {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`);
      return files[path];
    },
    async writeFile(path, content) {
      files[path] = content;
    },
    async mkdir() {},
  };
}

const stepJson = JSON.stringify({
  kind: "step", name: "analyze", description: "Analyze", tools: ["echo"], modelTier: "fast",
  maxSteps: 3, output: { type: "object" }, references: ["style"],
});
const knowledgeJson = JSON.stringify({ kind: "knowledge", name: "style", description: "Style guide" });

function basicFiles(): Record<string, string> {
  return {
    "/builtin/analyze/skill.json": stepJson, "/builtin/analyze/SKILL.md": "Do analysis.",
    "/builtin/style/skill.json": knowledgeJson, "/builtin/style/SKILL.md": "Be brief.",
  };
}

const generatedSkill: StepSkill = {
  kind: "step", name: "gen", description: "Generated", tools: [], modelTier: "standard",
  maxSteps: 4, output: { type: "object" }, references: [], generated: false, prompt: "Research things.",
};

describe("SkillStore", () => {
  it("loads a step skill with its prompt", async () => {
    const set = await new SkillStore(["/builtin"], memoryFs(basicFiles())).load();
    expect(set.steps.get("analyze")).toMatchObject({ modelTier: "fast", prompt: "Do analysis.", generated: false });
  });

  it("applies defaults for omitted step fields", async () => {
    const fs = memoryFs({
      "/builtin/s/skill.json": JSON.stringify({ kind: "step", name: "s", description: "d", output: { type: "object" } }),
      "/builtin/s/SKILL.md": "x",
    });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(set.steps.get("s")).toMatchObject({
      tools: [], references: [], generated: false, modelTier: "standard", maxSteps: 6,
    });
  });

  it("lets a later root override a skill by name", async () => {
    const fs = memoryFs({
      "/builtin/analyze/skill.json": stepJson, "/builtin/analyze/SKILL.md": "Built-in.",
      "/user/analyze/skill.json": stepJson, "/user/analyze/SKILL.md": "User version.",
    });
    const set = await new SkillStore(["/builtin", "/user"], fs).load();
    expect(set.steps.get("analyze")?.prompt).toBe("User version.");
  });

  it("ignores a directory without skill.json", async () => {
    const fs = memoryFs({ ...basicFiles(), "/builtin/notes/README.txt": "hi" });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(set.steps.size).toBe(1);
  });

  it("loads plan and planning skills", async () => {
    const fs = memoryFs({
      "/builtin/p/skill.json": JSON.stringify({ kind: "plan", name: "p", outputSkill: "analyze" }),
      "/builtin/p/SKILL.md": "Plan it.",
      "/builtin/planning/skill.json": JSON.stringify({ kind: "planning", name: "planning" }),
      "/builtin/planning/SKILL.md": "Plan rules.",
    });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(set.plans.get("p")).toMatchObject({ outputSkill: "analyze", prompt: "Plan it." });
    expect(set.planning?.prompt).toBe("Plan rules.");
  });

  // Review Focus 5
  it("fails to load a malformed skill.json and names the file", async () => {
    const fs = memoryFs({ "/builtin/bad/skill.json": "{ not json", "/builtin/bad/SKILL.md": "x" });
    const error = await new SkillStore(["/builtin"], fs).load().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SkillLoadError);
    expect((error as SkillLoadError).info).toEqual({
      code: "SKILL_CONFIG_UNPARSABLE", params: { path: "/builtin/bad/skill.json", detail: expect.any(String) },
    });
  });

  it("reports a skill.json of the wrong shape with the validator's text as detail", async () => {
    const fs = memoryFs({ "/builtin/bad/skill.json": JSON.stringify({ kind: "step" }), "/builtin/bad/SKILL.md": "x" });
    const error = await new SkillStore(["/builtin"], fs).load().catch((e: unknown) => e);
    expect((error as SkillLoadError).info).toEqual({
      code: "SKILL_CONFIG_INVALID", params: { path: "/builtin/bad/skill.json", detail: expect.stringContaining("name") },
    });
  });

  it("reports a skill folder whose SKILL.md cannot be read", async () => {
    const fs = memoryFs({ "/builtin/bad/skill.json": JSON.stringify({ kind: "planning", name: "planning" }) });
    const error = await new SkillStore(["/builtin"], fs).load().catch((e: unknown) => e);
    expect((error as SkillLoadError).info).toEqual({
      code: "SKILL_PROMPT_UNREADABLE", params: { path: "/builtin/bad/SKILL.md", detail: expect.any(String) },
    });
  });

  it("saves a generated skill under the last root", async () => {
    const fs = memoryFs({});
    await new SkillStore(["/builtin", "/user"], fs).saveGenerated({ ...generatedSkill, name: "research" });
    expect(Object.keys(fs.files)).toEqual(
      expect.arrayContaining(["/user/generated/research/skill.json", "/user/generated/research/SKILL.md"]),
    );
  });

  it("does not let a generated skill override a human skill in the same root", async () => {
    const fs = memoryFs({
      "/user/analyze/skill.json": stepJson, "/user/analyze/SKILL.md": "Human.",
      "/user/generated/analyze/skill.json": stepJson, "/user/generated/analyze/SKILL.md": "Generated.",
    });
    const set = await new SkillStore(["/builtin", "/user"], fs).load();
    expect(set.steps.get("analyze")).toMatchObject({ prompt: "Human.", generated: false });
  });

  it("does not let a generated skill override a human skill from an earlier root", async () => {
    const fs = memoryFs({
      "/builtin/analyze/skill.json": stepJson, "/builtin/analyze/SKILL.md": "Human.",
      "/user/generated/analyze/skill.json": stepJson, "/user/generated/analyze/SKILL.md": "Generated.",
    });
    const set = await new SkillStore(["/builtin", "/user"], fs).load();
    expect(set.steps.get("analyze")).toMatchObject({ prompt: "Human.", generated: false });
  });

  it("rejects an unsafe generated skill name and writes nothing", async () => {
    const fs = memoryFs({});
    const store = new SkillStore(["/user"], fs);
    const error = await store.saveGenerated({ ...generatedSkill, name: "../../x" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SkillLoadError);
    expect((error as SkillLoadError).info).toEqual({ code: "GENERATED_SKILL_NAME_INVALID", params: { skill: "../../x" } });
    expect(fs.files).toEqual({});
  });

  it("rejects an upper-case generated skill name", async () => {
    const store = new SkillStore(["/user"], memoryFs({}));
    await expect(store.saveGenerated({ ...generatedSkill, name: "Research" })).rejects.toThrow(SkillLoadError);
  });

  it("leaves later loads working when saving fails after the first file is written", async () => {
    const fs = memoryFs({});
    let writes = 0;
    const failing: SkillFs = {
      ...fs,
      writeFile: async (path, content) => {
        if (++writes === 2) throw new Error("ENOSPC");
        await fs.writeFile(path, content);
      },
    };
    const store = new SkillStore(["/user"], failing);
    await expect(store.saveGenerated({ ...generatedSkill, name: "research" })).rejects.toThrow("ENOSPC");
    expect((await store.load()).steps.size).toBe(0);
  });

  it("ignores a stray file in a skills root", async () => {
    const fs = memoryFs({ ...basicFiles(), "/builtin/README.md": "notes" });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(set.steps.size).toBe(1);
  });

  it("round-trips a generated skill with generated=true", async () => {
    const fs = memoryFs({});
    const store = new SkillStore(["/user"], fs);
    await store.saveGenerated({ ...generatedSkill, name: "research" });
    const set = await store.load();
    expect(set.steps.get("research")).toMatchObject({ generated: true, prompt: "Research things." });
  });

  it("loads pinned tool arguments from skill.json", async () => {
    const json = JSON.stringify({ kind: "step", name: "lookup", description: "d", tools: ["search"],
      output: { type: "object" }, toolArgs: { search: { columns: ["a"] } } });
    const fs = memoryFs({ "/builtin/lookup/skill.json": json, "/builtin/lookup/SKILL.md": "x" });
    expect((await new SkillStore(["/builtin"], fs).load()).steps.get("lookup")?.toolArgs).toEqual({ search: { columns: ["a"] } });
  });
});

describe("buildSystemPrompt", () => {
  it("builds a system prompt from the skill, its references and the framework suffix", async () => {
    const set = await new SkillStore(["/builtin"], memoryFs(basicFiles())).load();
    const prompt = buildSystemPrompt(set.steps.get("analyze")!, set);
    expect(prompt).toContain("Do analysis.");
    expect(prompt).toContain("## style\nBe brief.");
    expect(prompt.endsWith(FRAMEWORK_PROMPT_SUFFIX)).toBe(true);
  });
});

describe("findSkillProblems", () => {
  // Review Focus 5
  it("reports a step skill that references an unknown tool or knowledge skill", async () => {
    const fs = memoryFs({
      "/builtin/s/skill.json": JSON.stringify({
        kind: "step", name: "s", description: "d", output: { type: "object" }, tools: ["nope"], references: ["ghost"],
      }),
      "/builtin/s/SKILL.md": "x",
    });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(findSkillProblems(set, ["echo"])).toEqual([
      { code: "SKILL_UNKNOWN_TOOL", params: { skill: "s", tool: "nope" } },
      { code: "SKILL_UNKNOWN_KNOWLEDGE", params: { skill: "s", knowledge: "ghost" } },
    ]);
  });

  it("reports a plan skill whose outputSkill is not a step", async () => {
    const fs = memoryFs({
      "/builtin/p/skill.json": JSON.stringify({ kind: "plan", name: "p", outputSkill: "missing" }),
      "/builtin/p/SKILL.md": "x",
    });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(findSkillProblems(set, [])).toEqual([{ code: "PLAN_OUTPUT_SKILL_MISSING", params: { plan: "p", skill: "missing" } }]);
  });

  it("reports a step skill whose output schema is not an object schema", async () => {
    const fs = memoryFs({
      "/builtin/s/skill.json": JSON.stringify({ kind: "step", name: "s", description: "d", output: { type: "string" } }),
      "/builtin/s/SKILL.md": "x",
    });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(findSkillProblems(set, [])).toEqual([{ code: "SKILL_OUTPUT_NOT_OBJECT", params: { skill: "s" } }]);
  });

  it("reports a step skill whose output schema cannot be turned into a validator", async () => {
    const fs = memoryFs({
      "/builtin/s/skill.json": JSON.stringify({
        kind: "step", name: "s", description: "d", output: { type: "object", properties: { a: { type: "nonsense" } } },
      }),
      "/builtin/s/SKILL.md": "x",
    });
    const set = await new SkillStore(["/builtin"], fs).load();
    expect(findSkillProblems(set, [])).toEqual([
      { code: "SKILL_OUTPUT_INVALID", params: { skill: "s", detail: expect.any(String) } },
    ]);
  });

  it("reports nothing for a consistent set", async () => {
    const set = await new SkillStore(["/builtin"], memoryFs(basicFiles())).load();
    expect(findSkillProblems(set, ["echo"])).toEqual([]);
  });
});
