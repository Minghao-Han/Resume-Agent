import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { defineTool, type SkillFs, type Tool } from "@/lib/framework";
import { createSkillFs } from "../runtime";
import {
  buildAssistantTools, MAX_SKILL_JSON_CHARS, MAX_SKILL_MD_CHARS, nodeSkillDirFs, SKILL_TOOL_NAMES,
  type SkillAdminDeps, type SkillDirFs,
} from "./skillAdminTools";

const ctx = { runId: "r", taskIndex: 1, input: {} };
const output = { type: "object", properties: { reply: { type: "string" } }, required: ["reply"] };

const resumeTools: Tool[] = [
  defineTool({ name: "get_profile", description: "p", access: "read", inputSchema: z.object({}), execute: async () => ({}) }),
  defineTool({
    name: "get_highlights", description: "h", access: "read",
    inputSchema: z.object({ fields: z.array(z.enum(["title", "tags"])) }), execute: async () => ({}),
  }),
];

const stepJson = (name: string, over: Record<string, unknown> = {}) =>
  ({ kind: "step", name, description: `Do ${name}.`, output, ...over });
const json = (value: unknown) => JSON.stringify(value);

function step(root: string, name: string, over: Record<string, unknown> = {}): Record<string, string> {
  return { [`${root}/${name}/skill.json`]: json(stepJson(name, over)), [`${root}/${name}/SKILL.md`]: `Do ${name}.` };
}

function knowledge(root: string, name: string): Record<string, string> {
  return {
    [`${root}/${name}/skill.json`]: json({ kind: "knowledge", name, description: `About ${name}.` }),
    [`${root}/${name}/SKILL.md`]: `About ${name}.`,
  };
}

function plan(root: string, name: string, outputSkill: string): Record<string, string> {
  return {
    [`${root}/${name}/skill.json`]: json({ kind: "plan", name, outputSkill }), [`${root}/${name}/SKILL.md`]: "Plan.",
    [`${root}/planning/skill.json`]: json({ kind: "planning", name: "planning" }), [`${root}/planning/SKILL.md`]: "Split.",
  };
}

type Memory = { files: Record<string, string>; writes: string[]; deps: SkillAdminDeps };

/** Skill files in memory; a folder "exists" when some file is under it. */
function memory(files: Record<string, string>, roots = { builtIn: "/b", user: "/b" }): Memory {
  const writes: string[] = [];
  const exists = (path: string) => path in files || Object.keys(files).some((p) => p.startsWith(`${path}/`)) ||
    path === roots.builtIn || path === roots.user;
  const fs: SkillFs = {
    async readdir(dir) {
      const prefix = `${dir}/`;
      return [...new Set(Object.keys(files).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]))];
    },
    async readFile(path) {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`);
      return files[path];
    },
    async writeFile(path, content) {
      writes.push(path);
      files[path] = content;
    },
    async mkdir() {},
  };
  const dirs: SkillDirFs = {
    async realpath(path) {
      if (!exists(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return path;
    },
    async removeDir(path) {
      writes.push(`rm ${path}`);
      for (const p of Object.keys(files)) if (p.startsWith(`${path}/`)) delete files[p];
    },
  };
  return { files, writes, deps: { roots, fs, dirs, resumeTools } };
}

function tool(deps: SkillAdminDeps, name: string): Tool {
  return buildAssistantTools(deps).get(name)!;
}

async function call(deps: SkillAdminDeps, name: string, args: unknown): Promise<Record<string, unknown>> {
  const t = tool(deps, name);
  return (await t.execute(t.inputSchema.parse(args), ctx)) as Record<string, unknown>;
}

describe("buildAssistantTools", () => {
  it("registers exactly the four skill tools", () => {
    expect(buildAssistantTools(memory({}).deps).list().map((t) => t.name)).toEqual(SKILL_TOOL_NAMES);
  });

  it("declares the two reading tools read and the two changing tools write", () => {
    const access = Object.fromEntries(buildAssistantTools(memory({}).deps).list().map((t) => [t.name, t.access]));
    expect(access).toEqual({ list_skills: "read", read_skill: "read", write_skill: "write", delete_skill: "write" });
  });
});

describe("list_skills", () => {
  it("lists each skill's name, kind, description, origin and status", async () => {
    const result = await call(memory(step("/b", "alpha")).deps, "list_skills", {});
    expect(result.skills).toEqual([
      { name: "alpha", kind: "step", description: "Do alpha.", origin: "built-in", status: "active", problems: [] },
    ]);
  });

  it("lists the problems that keep a skill from loading", async () => {
    const result = await call(memory(step("/b", "alpha", { tools: ["nope"] })).deps, "list_skills", {});
    expect(result.skills).toEqual([expect.objectContaining({ problems: ['Skill "alpha" uses tool "nope", which does not exist'] })]);
  });

  it("tells whether user edits go to the built-in folder", async () => {
    const result = await call(memory({}).deps, "list_skills", {});
    expect(result).toMatchObject({ userFolderIsBuiltIn: true, userFolder: "/b" });
  });
});

describe("read_skill", () => {
  it("returns the skill.json object and the SKILL.md text", async () => {
    const result = await call(memory(step("/b", "alpha")).deps, "read_skill", { name: "alpha" });
    expect(result).toMatchObject({ name: "alpha", origin: "built-in", skillJson: stepJson("alpha"), skillMd: "Do alpha." });
  });

  it("reads the user root's copy of a replaced built-in skill", async () => {
    const files = { ...step("/b", "alpha"), "/u/alpha/skill.json": json(stepJson("alpha")), "/u/alpha/SKILL.md": "Mine." };
    const result = await call(memory(files, { builtIn: "/b", user: "/u" }).deps, "read_skill", { name: "alpha" });
    expect(result).toMatchObject({ origin: "user", skillMd: "Mine." });
  });

  it("returns the raw text of a skill.json that is not JSON", async () => {
    const result = await call(memory({ "/b/alpha/skill.json": "{", "/b/alpha/SKILL.md": "x" }).deps, "read_skill", { name: "alpha" });
    expect(result).toMatchObject({ skillJsonText: "{", loadError: expect.any(String) });
  });

  it("answers an unknown name with an error", async () => {
    expect(await call(memory({}).deps, "read_skill", { name: "gone" })).toEqual({ error: 'There is no skill named "gone".' });
  });
});

describe("write_skill", () => {
  it("creates a new skill in the user root, SKILL.md before skill.json", async () => {
    const m = memory({});
    const result = await call(m.deps, "write_skill", { name: "alpha", skillMd: "Do it.", skillJson: stepJson("alpha") });
    expect(m.writes).toEqual(["/b/alpha/SKILL.md", "/b/alpha/skill.json"]);
    expect(result).toMatchObject({ ok: true, written: ["/b/alpha/SKILL.md", "/b/alpha/skill.json"] });
  });

  it("replaces only SKILL.md when only SKILL.md is given", async () => {
    const m = memory(step("/b", "alpha"));
    await call(m.deps, "write_skill", { name: "alpha", skillMd: "Do it better." });
    expect([m.writes, m.files["/b/alpha/SKILL.md"]]).toEqual([["/b/alpha/SKILL.md"], "Do it better."]);
  });

  it("edits a built-in skill in place when the user root is the built-in root", async () => {
    const result = await call(memory(step("/b", "alpha")).deps, "write_skill", { name: "alpha", skillMd: "New." });
    expect(result.note).toMatch(/built-in skills folder/);
  });

  it("copies a built-in skill into a separate user root and leaves the built-in files alone", async () => {
    const m = memory(step("/b", "alpha"), { builtIn: "/b", user: "/u" });
    await call(m.deps, "write_skill", { name: "alpha", skillMd: "Mine." });
    expect([m.writes, m.files["/b/alpha/SKILL.md"], m.files["/u/alpha/skill.json"]]).toEqual(
      [["/u/alpha/SKILL.md", "/u/alpha/skill.json"], "Do alpha.", m.files["/b/alpha/skill.json"]],
    );
  });

  it("says that the user root's copy replaces the built-in skill", async () => {
    const result = await call(memory(step("/b", "alpha"), { builtIn: "/b", user: "/u" }).deps, "write_skill", { name: "alpha", skillMd: "Mine." });
    expect(result).toMatchObject({ replacesBuiltIn: true, note: expect.stringMatching(/replaces the built-in skill/) });
  });

  it("refuses to change the kind of a built-in skill from a separate user root", async () => {
    const m = memory(knowledge("/b", "guide"), { builtIn: "/b", user: "/u" });
    const result = await call(m.deps, "write_skill", { name: "guide", skillJson: stepJson("guide") });
    expect([result.error, m.writes]).toEqual([expect.stringMatching(/would not replace it/), []]);
  });

  it("refuses a new skill without both files", async () => {
    const result = await call(memory({}).deps, "write_skill", { name: "alpha", skillMd: "Do it." });
    expect(result.error).toMatch(/needs both/);
  });

  it("refuses a skill.json whose name is not the skill's name", async () => {
    const result = await call(memory({}).deps, "write_skill", { name: "alpha", skillMd: "x", skillJson: stepJson("beta") });
    expect(result.error).toMatch(/"name" must be "alpha"/);
  });

  it("refuses a skill.json that does not match the skill format and writes nothing", async () => {
    const m = memory({});
    const result = await call(m.deps, "write_skill", { name: "alpha", skillMd: "x", skillJson: { kind: "step", name: "alpha" } });
    expect([result.problems, m.writes]).toEqual([[expect.stringMatching(/does not match the skill format/)], []]);
  });

  it("refuses a step skill that uses a skill tool", async () => {
    const result = await call(memory({}).deps, "write_skill", {
      name: "alpha", skillMd: "x", skillJson: stepJson("alpha", { tools: ["write_skill"] }),
    });
    expect(result.problems).toEqual(['Skill "alpha" uses tool "write_skill", which does not exist']);
  });

  it("refuses pinned tool arguments the tool rejects", async () => {
    const result = await call(memory({}).deps, "write_skill", {
      name: "alpha", skillMd: "x", skillJson: stepJson("alpha", { tools: ["get_highlights"], toolArgs: { get_highlights: { fields: ["salary"] } } }),
    });
    expect(result.problems).toEqual([expect.stringMatching(/does not accept/)]);
  });

  it("refuses a reference to a knowledge skill that does not exist", async () => {
    const result = await call(memory({}).deps, "write_skill", {
      name: "alpha", skillMd: "x", skillJson: stepJson("alpha", { references: ["gone"] }),
    });
    expect(result.problems).toEqual([expect.stringMatching(/knowledge skill "gone"/)]);
  });

  it("refuses an output schema whose type is not object", async () => {
    const result = await call(memory({}).deps, "write_skill", {
      name: "alpha", skillMd: "x", skillJson: stepJson("alpha", { output: { type: "string" } }),
    });
    expect(result.problems).toEqual([expect.stringMatching(/type is "object"/)]);
  });

  it("refuses a change that breaks another skill", async () => {
    const m = memory({ ...knowledge("/b", "guide"), ...step("/b", "alpha", { references: ["guide"] }) });
    const result = await call(m.deps, "write_skill", { name: "guide", skillJson: stepJson("guide") });
    expect(result.problems).toEqual([expect.stringMatching(/^Skill "alpha" refers to knowledge skill "guide"/)]);
  });

  it("writes even when an unrelated skill was already broken", async () => {
    const m = memory(step("/b", "broken", { tools: ["nope"] }));
    expect(await call(m.deps, "write_skill", { name: "alpha", skillMd: "x", skillJson: stepJson("alpha") })).toMatchObject({ ok: true });
  });

  it("checks the assistant skill against the skill tools", async () => {
    const result = await call(memory({}).deps, "write_skill", {
      name: "assistant", skillMd: "x", skillJson: stepJson("assistant", { tools: ["read_skill"] }),
    });
    expect(result).toMatchObject({ ok: true });
  });

  it.each(["../escape", "/etc/passwd", "README.md", "Alpha", "a/b"])("refuses the name %j", async (name) => {
    const m = memory({});
    const result = await call(m.deps, "write_skill", { name, skillMd: "x", skillJson: stepJson(name) });
    expect([result.error, m.writes]).toEqual([expect.stringMatching(/not a valid skill name/), []]);
  });

  it("refuses the generated folder", async () => {
    const result = await call(memory({}).deps, "write_skill", { name: "generated", skillMd: "x", skillJson: stepJson("generated") });
    expect(result.error).toMatch(/not a valid skill name/);
  });

  it("rejects a SKILL.md longer than the cap", () => {
    const schema = tool(memory({}).deps, "write_skill").inputSchema;
    expect(schema.safeParse({ name: "alpha", skillMd: "x".repeat(MAX_SKILL_MD_CHARS + 1) }).success).toBe(false);
  });

  it("rejects a skill.json longer than the cap", () => {
    const schema = tool(memory({}).deps, "write_skill").inputSchema;
    const skillJson = stepJson("alpha", { description: "x".repeat(MAX_SKILL_JSON_CHARS) });
    expect(schema.safeParse({ name: "alpha", skillJson }).success).toBe(false);
  });

  it("rejects a call that gives neither file", () => {
    expect(tool(memory({}).deps, "write_skill").inputSchema.safeParse({ name: "alpha" }).success).toBe(false);
  });
});

describe("delete_skill", () => {
  it("removes the skill's folder from the user root", async () => {
    const m = memory(step("/b", "alpha"));
    const result = await call(m.deps, "delete_skill", { name: "alpha" });
    expect([result, m.writes]).toEqual([expect.objectContaining({ ok: true, deleted: "/b/alpha" }), ["rm /b/alpha"]]);
  });

  it("refuses a skill another skill refers to, naming it", async () => {
    const m = memory({ ...knowledge("/b", "guide"), ...step("/b", "alpha", { references: ["guide"] }) });
    const result = await call(m.deps, "delete_skill", { name: "guide" });
    expect([result.dependents, m.writes]).toEqual([["alpha"], []]);
  });

  it("refuses the output skill of a plan, naming the plan", async () => {
    const result = await call(memory({ ...plan("/b", "flow", "alpha"), ...step("/b", "alpha") }).deps, "delete_skill", { name: "alpha" });
    expect(result.dependents).toEqual(["flow"]);
  });

  it("refuses the planning skill while a plan needs it", async () => {
    const result = await call(memory({ ...plan("/b", "flow", "alpha"), ...step("/b", "alpha") }).deps, "delete_skill", { name: "planning" });
    expect(result.dependents).toEqual(["flow"]);
  });

  it("deletes a referenced skill once its dependent is gone", async () => {
    const m = memory({ ...knowledge("/b", "guide"), ...step("/b", "alpha", { references: ["guide"] }) });
    await call(m.deps, "delete_skill", { name: "alpha" });
    expect(await call(m.deps, "delete_skill", { name: "guide" })).toMatchObject({ ok: true });
  });

  it("refuses a skill the app runs by name when no other copy is left", async () => {
    const result = await call(memory(step("/b", "extract-highlights")).deps, "delete_skill", { name: "extract-highlights" });
    expect(result.error).toMatch(/runs "extract-highlights" directly/);
  });

  it("deletes the user root's copy of a built-in skill, bringing the built-in one back", async () => {
    const files = { ...step("/b", "extract-highlights"), ...step("/u", "extract-highlights") };
    const result = await call(memory(files, { builtIn: "/b", user: "/u" }).deps, "delete_skill", { name: "extract-highlights" });
    expect(result).toMatchObject({ ok: true, note: expect.stringMatching(/built-in skill .* is used again/) });
  });

  it("refuses a skill that exists only in a separate built-in root", async () => {
    const m = memory(step("/b", "alpha"), { builtIn: "/b", user: "/u" });
    const result = await call(m.deps, "delete_skill", { name: "alpha" });
    expect([result.error, m.writes]).toEqual([expect.stringMatching(/Built-in skills cannot be deleted/), []]);
  });

  it("refuses a skill that does not exist", async () => {
    expect((await call(memory({}).deps, "delete_skill", { name: "gone" })).error).toMatch(/no skill "gone"/);
  });

  it.each(["..", "generated", "README.md"])("refuses the name %j", async (name) => {
    const m = memory(step("/b", "alpha"));
    const result = await call(m.deps, "delete_skill", { name });
    expect([result.error, m.writes]).toEqual([expect.stringMatching(/not a valid skill name/), []]);
  });
});

describe("skill tools on a real temporary directory", () => {
  let dir: string;
  let root: string;
  let outside: string;
  const deps = (): SkillAdminDeps => ({ roots: { builtIn: root, user: root }, fs: createSkillFs(), dirs: nodeSkillDirFs, resumeTools });
  const files = { skillMd: "Do it.", skillJson: stepJson("alpha") };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "skill-tools-"));
    root = join(dir, "skills");
    outside = join(dir, "outside");
    await mkdir(root);
    await mkdir(outside);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes both files of a new skill", async () => {
    await call(deps(), "write_skill", { name: "alpha", ...files });
    expect(await readFile(join(root, "alpha", "SKILL.md"), "utf8")).toBe("Do it.");
  });

  it("deletes a skill folder", async () => {
    await call(deps(), "write_skill", { name: "alpha", ...files });
    await call(deps(), "delete_skill", { name: "alpha" });
    await expect(lstat(join(root, "alpha"))).rejects.toThrow();
  });

  it("refuses to write into a skill folder that links outside the root", async () => {
    await symlink(outside, join(root, "alpha"));
    const result = await call(deps(), "write_skill", { name: "alpha", ...files });
    expect(result.error).toMatch(/link/);
    await expect(lstat(join(outside, "SKILL.md"))).rejects.toThrow();
  });

  it("refuses to write a SKILL.md that is a link", async () => {
    await call(deps(), "write_skill", { name: "alpha", ...files });
    await writeFile(join(outside, "target.md"), "keep");
    await rm(join(root, "alpha", "SKILL.md"));
    await symlink(join(outside, "target.md"), join(root, "alpha", "SKILL.md"));
    const result = await call(deps(), "write_skill", { name: "alpha", skillMd: "overwrite" });
    expect([result.error, await readFile(join(outside, "target.md"), "utf8")]).toEqual([expect.stringMatching(/link/), "keep"]);
  });

  it("refuses to delete a skill folder that links outside the root", async () => {
    await writeFile(join(outside, "skill.json"), json(stepJson("alpha")));
    await writeFile(join(outside, "SKILL.md"), "x");
    await symlink(outside, join(root, "alpha"));
    const result = await call(deps(), "delete_skill", { name: "alpha" });
    expect([result.error, (await lstat(join(outside, "skill.json"))).isFile()]).toEqual([expect.stringMatching(/link/), true]);
  });

  it("creates nothing outside the root for a name with ..", async () => {
    await call(deps(), "write_skill", { name: "../outside", ...files });
    await expect(lstat(join(outside, "SKILL.md"))).rejects.toThrow();
  });
});
