import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  AgentRuntime, defineTool, EventBus, PlanCache, SkillStore, ToolRegistry, type SkillFs, type Tool,
} from "@/lib/framework";
import {
  ASSISTANT_SKILL, loadCatalog, mentionableSkillNames, SKILL_NAME_PATTERN, skillRootsOf, type CatalogTools,
} from "./skillCatalog";

const CJK = /[一-鿿]/;

function memorySkillFs(files: Record<string, string>): SkillFs {
  return {
    async readdir(dir) {
      const prefix = `${dir}/`;
      return [...new Set(Object.keys(files).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]))];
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

const output = { type: "object", properties: { reply: { type: "string" } }, required: ["reply"] };

function step(name: string, over: Record<string, unknown> = {}, folder = name): Record<string, string> {
  return {
    [`${folder}/skill.json`]: JSON.stringify({ kind: "step", name, description: `Do ${name}.`, output, ...over }),
    [`${folder}/SKILL.md`]: `Do ${name}.`,
  };
}

function knowledge(name: string): Record<string, string> {
  return {
    [`${name}/skill.json`]: JSON.stringify({ kind: "knowledge", name, description: `About ${name}.` }),
    [`${name}/SKILL.md`]: `About ${name}.`,
  };
}

function under(root: string, files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([path, content]) => [`${root}/${path}`, content]));
}

const readTool = (name: string, schema: z.ZodType = z.object({})): Tool =>
  defineTool({ name, description: name, access: "read", inputSchema: schema, execute: async () => ({}) });

const tools: CatalogTools = {
  resume: [readTool("get_profile"), readTool("get_highlights", z.object({ fields: z.array(z.enum(["title", "tags"])) }))],
  assistant: [readTool("list_skills")],
};

const SAME = { builtIn: "/b", user: "/b" };
const SPLIT = { builtIn: "/b", user: "/u" };

async function catalog(files: Record<string, string>, roots = SAME) {
  return loadCatalog(roots, memorySkillFs(files), tools);
}

describe("skillRootsOf", () => {
  it("uses one root when the user root is the built-in one", () => {
    expect(skillRootsOf(["/b"])).toEqual({ builtIn: "/b", user: "/b" });
  });

  it("takes the built-in root first and the user root last", () => {
    expect(skillRootsOf(["/b", "/u"])).toEqual({ builtIn: "/b", user: "/u" });
  });
});

describe("SKILL_NAME_PATTERN", () => {
  it.each(["generate-resume", "a", "x_1"])("accepts %s", (name) => {
    expect(SKILL_NAME_PATTERN.test(name)).toBe(true);
  });

  it.each(["..", "../x", "/etc", "README.md", "Upper", "a/b", "", "-x", "a".repeat(65)])("refuses %j", (name) => {
    expect(SKILL_NAME_PATTERN.test(name)).toBe(false);
  });
});

describe("loadCatalog", () => {
  it("lists a skill of the built-in root with its kind, description and origin", async () => {
    const { entries } = await catalog(under("/b", step("alpha")));
    expect(entries).toEqual([
      expect.objectContaining({ name: "alpha", origin: "built-in", status: "active", folder: "/b/alpha" }),
    ]);
    expect(entries[0].skill).toMatchObject({ kind: "step", description: "Do alpha." });
  });

  it("labels a skill of a separate user root as user", async () => {
    const { entries } = await catalog(under("/u", step("alpha")), SPLIT);
    expect(entries[0]).toMatchObject({ name: "alpha", origin: "user", status: "active" });
  });

  it("labels a skill under generated/ as generated", async () => {
    const { entries } = await catalog(under("/b", step("gen-a", {}, "generated/gen-a")));
    expect(entries[0]).toMatchObject({ name: "gen-a", origin: "generated", status: "active" });
  });

  it("lets the user root's copy replace the built-in skill of the same name", async () => {
    const files = { ...under("/b", step("alpha")), ...under("/u", step("alpha", { description: "Mine." })) };
    const { entries, set } = await catalog(files, SPLIT);
    expect(entries.map((e) => [e.origin, e.status])).toEqual([["built-in", "replaced"], ["user", "active"]]);
    expect(set.steps.get("alpha")?.description).toBe("Mine.");
  });

  it("never lets a generated skill replace a human-written one", async () => {
    const { entries } = await catalog(under("/b", { ...step("alpha"), ...step("alpha", {}, "generated/alpha") }));
    expect(entries.map((e) => [e.origin, e.status])).toEqual([["built-in", "active"], ["generated", "replaced"]]);
  });

  it("ignores a folder without skill.json and a file in the root", async () => {
    const { entries } = await catalog({ "/b/README.md": "# Skills", "/b/notes/SKILL.md": "x" });
    expect(entries).toEqual([]);
  });

  it("reports a skill.json that is not JSON as a load error in English", async () => {
    const { entries } = await catalog({ "/b/alpha/skill.json": "{", "/b/alpha/SKILL.md": "x" });
    expect(entries[0]).toMatchObject({ name: "alpha", status: "broken", loadError: expect.stringMatching(/^skill\.json is not valid JSON/) });
  });

  it("reports a skill.json that does not match the skill format as a load error in English", async () => {
    const { entries } = await catalog({ "/b/alpha/skill.json": JSON.stringify({ kind: "step", name: "alpha" }), "/b/alpha/SKILL.md": "x" });
    // The zod message the framework gives as the `detail` of its error follows the fixed part.
    expect(entries[0].loadError).toMatch(/^skill\.json does not match the skill format: \S/);
    expect(CJK.test(entries[0].loadError ?? "")).toBe(false);
  });

  it("reports a missing SKILL.md as a load error", async () => {
    const { entries } = await catalog({ "/b/alpha/skill.json": JSON.stringify({ kind: "knowledge", name: "alpha", description: "" }) });
    expect(entries[0].loadError).toBe("SKILL.md cannot be read");
  });
});

describe("loadCatalog problems", () => {
  const problemsOf = async (files: Record<string, string>) => (await catalog(under("/b", files))).problems;

  it("finds none in skills that load and fit together", async () => {
    expect(await problemsOf({ ...step("alpha", { tools: ["get_profile"], references: ["guide"] }), ...knowledge("guide") })).toEqual([]);
  });

  it("names a tool that is not registered", async () => {
    expect(await problemsOf(step("alpha", { tools: ["write_file"] }))).toEqual([
      { skill: "alpha", problem: 'Skill "alpha" uses tool "write_file", which does not exist' },
    ]);
  });

  it("names a knowledge skill that does not exist", async () => {
    expect((await problemsOf(step("alpha", { references: ["gone"] })))[0].problem).toContain('knowledge skill "gone"');
  });

  it("refuses an output schema whose type is not object", async () => {
    expect((await problemsOf(step("alpha", { output: { type: "string" } })))[0].problem).toContain('type is "object"');
  });

  it("refuses a pinned argument the tool does not have", async () => {
    const files = step("alpha", { tools: ["get_highlights"], toolArgs: { get_highlights: { ids: ["x"] } } });
    expect((await problemsOf(files))[0].problem).toContain('argument "ids"');
  });

  it("refuses a pinned argument value the tool rejects", async () => {
    const files = step("alpha", { tools: ["get_highlights"], toolArgs: { get_highlights: { fields: ["salary"] } } });
    expect((await problemsOf(files))[0].problem).toContain("does not accept");
  });

  it("refuses pinned arguments for a tool outside the skill's tools", async () => {
    const files = step("alpha", { tools: [], toolArgs: { get_highlights: { fields: ["title"] } } });
    expect((await problemsOf(files))[0].problem).toContain("not in its tools");
  });

  it("names a plan whose output skill does not exist", async () => {
    const files = {
      "flow/skill.json": JSON.stringify({ kind: "plan", name: "flow", outputSkill: "gone" }), "flow/SKILL.md": "Plan.",
      "planning/skill.json": JSON.stringify({ kind: "planning", name: "planning" }), "planning/SKILL.md": "Split.",
    };
    expect(await problemsOf(files)).toEqual([{ skill: "flow", problem: 'Plan skill "flow" names output skill "gone", which is not a step skill' }]);
  });

  it("names a plan left without a planning skill", async () => {
    const files = { "flow/skill.json": JSON.stringify({ kind: "plan", name: "flow", outputSkill: "alpha" }), "flow/SKILL.md": "Plan.", ...step("alpha") };
    expect((await problemsOf(files))[0].problem).toContain("planning skill");
  });

  it("checks the assistant skill against the assistant tools", async () => {
    expect(await problemsOf(step(ASSISTANT_SKILL, { tools: ["list_skills"] }))).toEqual([]);
  });

  it("checks every other skill against the resume tools", async () => {
    expect(await problemsOf(step("alpha", { tools: ["list_skills"] }))).toHaveLength(1);
  });

  it("finds as many problems as the framework does for the same skills", async () => {
    const files = under("/b", {
      ...step("alpha", { tools: ["write_file"], references: ["gone"], output: { type: "string" } }),
      ...step("beta", { tools: ["get_highlights"], toolArgs: { get_highlights: { ids: [1], fields: ["salary"] } } }),
      "flow/skill.json": JSON.stringify({ kind: "plan", name: "flow", outputSkill: "gone" }), "flow/SKILL.md": "Plan.",
      "planning/skill.json": JSON.stringify({ kind: "planning", name: "planning" }), "planning/SKILL.md": "Split.",
    });
    const registry = new ToolRegistry();
    for (const tool of tools.resume) registry.register(tool);
    const runtime = new AgentRuntime({
      llm: { complete: async () => { throw new Error("not called"); } }, tools: registry,
      skillStore: new SkillStore(["/b"], memorySkillFs({ ...files })),
      planCache: new PlanCache("/c", { readFile: async () => null, writeFile: async () => {} }),
      bus: new EventBus({ capacity: 10 }), flags: { maxConcurrency: 1, forceReplan: true, logResultMap: false, eventQueueCapacity: 10 },
      log: () => {},
    });
    const frameworkCount = (await runtime.runSingleTask("alpha", {})).error?.causes?.length;
    expect((await catalog(files)).problems).toHaveLength(frameworkCount ?? 0);
  });

  it("writes every problem in English", async () => {
    const files = { ...step("alpha", { tools: ["x"], references: ["y"], output: { type: "array" } }) };
    for (const { problem } of await problemsOf(files)) expect(CJK.test(problem), problem).toBe(false);
  });
});

describe("mentionableSkillNames", () => {
  it("names every skill once, sorted, broken ones included", async () => {
    const files = { ...under("/b", { ...step("beta"), ...step("alpha") }), ...under("/u", step("alpha")), "/u/zeta/skill.json": "{" };
    expect(mentionableSkillNames(await catalog(files, SPLIT))).toEqual(["alpha", "beta", "zeta"]);
  });
});
