import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry, type SkillFs } from "@/lib/framework";
import {
  createAppendFile, createCacheFs, createEnvFileFs, createRun, createSkillFs, nodeDisk, onlySkill, resolveAppPaths,
  withoutSkill, type DiskFs,
} from "./runtime";

function errno(code: string): Error {
  return Object.assign(new Error(code), { code });
}

function fakeDisk(overrides: Partial<DiskFs> = {}): DiskFs & { calls: string[] } {
  const calls: string[] = [];
  const disk: DiskFs = {
    async readdir() { throw errno("ENOENT"); },
    async readFile() { throw errno("ENOENT"); },
    async writeFile(path, _content, options) {
      const extra = [options?.mode, options?.flag].filter((part) => part !== undefined);
      calls.push([`writeFile ${path}`, ...extra].join(" "));
    },
    async appendFile(path) { calls.push(`appendFile ${path}`); },
    async mkdir(path) { calls.push(`mkdir ${path}`); },
    async rename(from, to) { calls.push(`rename ${from} ${to}`); },
    async chmod(path, mode) { calls.push(`chmod ${path} ${mode}`); },
    async unlink(path) { calls.push(`unlink ${path}`); },
    ...overrides,
  };
  return Object.assign(disk, { calls });
}

describe("disk adapters", () => {
  it("lists a missing directory as empty", async () => {
    const fs = createSkillFs(fakeDisk({ readdir: async () => { throw errno("ENOENT"); } }));
    expect(await fs.readdir("/nope")).toEqual([]);
  });

  it("lists a path that is not a directory as empty", async () => {
    const fs = createSkillFs(fakeDisk({ readdir: async () => { throw errno("ENOTDIR"); } }));
    expect(await fs.readdir("/skills/README.md")).toEqual([]);
  });

  it("rethrows other readdir errors", async () => {
    const fs = createSkillFs(fakeDisk({ readdir: async () => { throw errno("EACCES"); } }));
    await expect(fs.readdir("/locked")).rejects.toThrow();
  });

  it("reads a missing cache file as null", async () => {
    expect(await createCacheFs(fakeDisk()).readFile("/c/flow.json")).toBeNull();
  });

  it("creates the parent directory before writing a cache file", async () => {
    const disk = fakeDisk();
    await createCacheFs(disk).writeFile("/c/plan-cache/flow.json", "{}");
    expect(disk.calls).toEqual(["mkdir /c/plan-cache", "writeFile /c/plan-cache/flow.json"]);
  });

  it("writes the env file owner-only through an exclusively created temp file", async () => {
    const disk = fakeDisk();
    await createEnvFileFs(disk).write("/d/.env", "A=1\n");
    const temp = /^writeFile (\/d\/\.env\.\d+\.[0-9a-f-]+\.tmp) 384 wx$/.exec(disk.calls[1])?.[1];
    expect(temp).toBeDefined();
    expect(disk.calls).toEqual(["mkdir /d", `writeFile ${temp} 384 wx`, `rename ${temp} /d/.env`, "chmod /d/.env 384"]);
  });

  it("gives each env file write its own temp file", async () => {
    const disk = fakeDisk();
    const fs = createEnvFileFs(disk);
    await Promise.all([fs.write("/d/.env", "A=1\n"), fs.write("/d/.env", "A=2\n")]);
    const temps = disk.calls.filter((c) => c.startsWith("writeFile"));
    expect(new Set(temps).size).toBe(2);
  });

  it("removes the temp file when the rename fails", async () => {
    const disk = fakeDisk({ rename: async () => { throw errno("EXDEV"); } });
    await expect(createEnvFileFs(disk).write("/d/.env", "A=1\n")).rejects.toThrow();
    const temp = disk.calls[1].split(" ")[1];
    expect(disk.calls.at(-1)).toBe(`unlink ${temp}`);
  });
});

describe("disk adapters on a real temporary directory", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "resume-agent-runtime-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("lists a real file as an empty directory", async () => {
    await writeFile(join(dir, "README.md"), "notes");
    expect(await createSkillFs(nodeDisk).readdir(join(dir, "README.md"))).toEqual([]);
  });

  it("leaves a real env file readable by its owner only", async () => {
    await createEnvFileFs(nodeDisk).write(join(dir, "data", ".env"), "A=1\n");
    expect((await stat(join(dir, "data", ".env"))).mode & 0o777).toBe(0o600);
  });

  it("never writes the content into a stale world-readable temp file", async () => {
    const stale = join(dir, ".env.tmp");
    await writeFile(stale, "old");
    await chmod(stale, 0o644);
    await createEnvFileFs(nodeDisk).write(join(dir, ".env"), "LLM_API_KEY=secret\n");
    expect(await readFile(stale, "utf8")).toBe("old");
  });

  it("leaves no temp file behind after a write", async () => {
    await createEnvFileFs(nodeDisk).write(join(dir, ".env"), "A=1\n");
    expect(await readdir(dir)).toEqual([".env"]);
  });

  it("appends a run log line under a directory that does not exist yet", async () => {
    await createAppendFile(nodeDisk)(join(dir, "runs", "r1.jsonl"), "{}\n");
    expect(await readFile(join(dir, "runs", "r1.jsonl"), "utf8")).toBe("{}\n");
  });
});

describe("resolveAppPaths", () => {
  it("uses the working directory as the data dir in development", () => {
    expect(resolveAppPaths({}, "/repo")).toEqual({
      dataDir: "/repo", envFile: "/repo/.env", skillRoots: ["/repo/skills"],
      planCacheDir: "/repo/storage/agent/plan-cache", runLogDir: "/repo/storage/agent/runs",
    });
  });

  it("resolves a relative data dir against the working directory", () => {
    expect(resolveAppPaths({ RESUME_AGENT_DATA_DIR: "." }, "/repo")).toMatchObject({
      dataDir: "/repo", skillRoots: ["/repo/skills"],
    });
  });

  it("falls back to the working directory for a whitespace-only data dir", () => {
    expect(resolveAppPaths({ RESUME_AGENT_DATA_DIR: "   " }, "/repo").dataDir).toBe("/repo");
  });

  it("adds the user skill root when a data dir is set", () => {
    expect(resolveAppPaths({ RESUME_AGENT_DATA_DIR: "/home/u/.resume-agent" }, "/pkg")).toMatchObject({
      envFile: "/home/u/.resume-agent/.env", skillRoots: ["/pkg/skills", "/home/u/.resume-agent/skills"],
    });
  });
});

describe("skill views", () => {
  const listings: Record<string, string[]> = {
    "/b": ["assistant", "flow", "generated"], "/b/generated": ["assistant", "g1"], "/u": ["assistant", "x"],
    "/b/flow": ["SKILL.md", "skill.json"],
  };
  const base: SkillFs = {
    readdir: async (dir) => listings[dir] ?? [], readFile: async () => "", writeFile: async () => {}, mkdir: async () => {},
  };
  const roots = ["/b", "/u"];

  it("hides the named skill folder in every root", async () => {
    const view = withoutSkill("assistant")(base, roots);
    expect([await view.readdir("/b"), await view.readdir("/u")]).toEqual([["flow", "generated"], ["x"]]);
  });

  it("hides a generated skill folder of the same name", async () => {
    expect(await withoutSkill("assistant")(base, roots).readdir("/b/generated")).toEqual(["g1"]);
  });

  it("shows only the named skill folder in every root", async () => {
    const view = onlySkill("assistant")(base, roots);
    expect([await view.readdir("/b"), await view.readdir("/u")]).toEqual([["assistant"], ["assistant"]]);
  });

  it("shows no generated skill in a view of one skill", async () => {
    expect(await onlySkill("assistant")(base, roots).readdir("/b/generated")).toEqual([]);
  });

  it("leaves the listing inside a skill folder unchanged", async () => {
    expect(await onlySkill("assistant")(base, roots).readdir("/b/flow")).toEqual(["SKILL.md", "skill.json"]);
  });
});

describe("createRun", () => {
  const config = { apiKey: "k", models: { fast: "f", standard: "s", strong: "g" } };
  const flags = { maxConcurrency: 3, forceReplan: false, logResultMap: false, eventQueueCapacity: 1000 };
  const base = () => ({
    config, flags, paths: resolveAppPaths({}, "/repo"), tools: new ToolRegistry(),
    llm: { complete: vi.fn() }, log: () => {},
  });

  it("gives every run its own event bus", () => {
    const disk = fakeDisk();
    expect(createRun({ ...base(), disk }).bus).not.toBe(createRun({ ...base(), disk }).bus);
  });

  it("delivers events to the subscribers passed in", async () => {
    const seen: string[] = [];
    const { runtime } = createRun({ ...base(), disk: fakeDisk(), subscribers: [{ name: "t", handle: (e) => void seen.push(e.type) }] });
    await runtime.runSingleTask("no-such-skill", {});
    expect(seen).toEqual(["RUN_STARTED", "RUN_COMPLETED"]);
  });

  it("loads the run's skills through the skill view it is given", async () => {
    const listed: string[] = [];
    const skillView = (fs: SkillFs): SkillFs => ({ ...fs, readdir: async (dir) => (listed.push(dir), []) });
    await createRun({ ...base(), disk: fakeDisk(), skillView }).runtime.runSingleTask("no-such-skill", {});
    expect(listed).toContain("/repo/skills");
  });

  it("writes the JSONL run log only when logResultMap is on", async () => {
    const off = fakeDisk();
    await createRun({ ...base(), disk: off }).runtime.runSingleTask("no-such-skill", {});
    expect(off.calls.some((c) => c.startsWith("appendFile"))).toBe(false);

    const on = fakeDisk();
    await createRun({ ...base(), flags: { ...flags, logResultMap: true }, disk: on }).runtime.runSingleTask("no-such-skill", {});
    expect(on.calls.some((c) => /^appendFile \/repo\/storage\/agent\/runs\/.+\.jsonl$/.test(c))).toBe(true);
  });
});
