import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, stat, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "@/lib/framework";
import {
  createAppendFile, createCacheFs, createEnvFileFs, createRun, createSkillFs, nodeDisk, resolveAppPaths,
  type DiskFs,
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
      calls.push(options?.mode === undefined ? `writeFile ${path}` : `writeFile ${path} ${options.mode}`);
    },
    async appendFile(path) { calls.push(`appendFile ${path}`); },
    async mkdir(path) { calls.push(`mkdir ${path}`); },
    async rename(from, to) { calls.push(`rename ${from} ${to}`); },
    async chmod(path, mode) { calls.push(`chmod ${path} ${mode}`); },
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

  it("writes the env file owner-only through a temp file", async () => {
    const disk = fakeDisk();
    await createEnvFileFs(disk).write("/d/.env", "A=1\n");
    expect(disk.calls).toEqual(["mkdir /d", "writeFile /d/.env.tmp 384", "rename /d/.env.tmp /d/.env", "chmod /d/.env 384"]);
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

  it("adds the user skill root when a data dir is set", () => {
    expect(resolveAppPaths({ RESUME_AGENT_DATA_DIR: "/home/u/.resume-agent" }, "/pkg")).toMatchObject({
      envFile: "/home/u/.resume-agent/.env", skillRoots: ["/pkg/skills", "/home/u/.resume-agent/skills"],
    });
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

  it("writes the JSONL run log only when logResultMap is on", async () => {
    const off = fakeDisk();
    await createRun({ ...base(), disk: off }).runtime.runSingleTask("no-such-skill", {});
    expect(off.calls.some((c) => c.startsWith("appendFile"))).toBe(false);

    const on = fakeDisk();
    await createRun({ ...base(), flags: { ...flags, logResultMap: true }, disk: on }).runtime.runSingleTask("no-such-skill", {});
    expect(on.calls.some((c) => /^appendFile \/repo\/storage\/agent\/runs\/.+\.jsonl$/.test(c))).toBe(true);
  });
});
