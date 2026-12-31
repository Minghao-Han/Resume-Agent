// Composition root of the agent framework: the only place it touches the real disk.
import * as fsp from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import {
  AgentRuntime, consoleSubscriber, EventBus, jsonlSubscriber, createLlmClient, PlanCache, SkillStore,
  type AgentFlags, type CacheFs, type EventSubscriber, type GeneratedSkillPolicy, type LlmClient, type LlmConfig,
  type SkillFs, type ToolRegistry,
} from "@/lib/framework";
import { DatabaseSettingsStore } from "@/lib/settings/databaseSettings";
import { LlmSettingsStore, type EnvFileFs } from "@/lib/settings/llmSettings";
import { withLlmLog } from "./llmLog";

/** The subset of node:fs/promises the app uses; tests pass a fake. */
export interface DiskFs {
  readdir(path: string): Promise<string[]>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, content: string, options?: { mode?: number; flag?: "wx" }): Promise<void>;
  appendFile(path: string, content: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  rename(from: string, to: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  unlink(path: string): Promise<void>;
}

export const nodeDisk: DiskFs = {
  readdir: (path) => fsp.readdir(path),
  readFile: (path, encoding) => fsp.readFile(path, encoding),
  writeFile: (path, content, options) => fsp.writeFile(path, content, options),
  appendFile: (path, content) => fsp.appendFile(path, content),
  mkdir: (path, options) => fsp.mkdir(path, options),
  rename: (from, to) => fsp.rename(from, to),
  chmod: (path, mode) => fsp.chmod(path, mode),
  unlink: (path) => fsp.unlink(path),
};

const OWNER_ONLY = 0o600;

function hasCode(err: unknown, ...codes: string[]): boolean {
  return err instanceof Error && codes.includes((err as NodeJS.ErrnoException).code ?? "");
}

async function readOrNull(disk: DiskFs, path: string): Promise<string | null> {
  try {
    return await disk.readFile(path, "utf8");
  } catch (err) {
    if (hasCode(err, "ENOENT")) return null;
    throw err;
  }
}

export function createSkillFs(disk: DiskFs = nodeDisk): SkillFs {
  return {
    async readdir(dir) {
      try {
        return await disk.readdir(dir);
      } catch (err) {
        // A missing root, or a stray file such as README.md in a skills root, holds no skills.
        if (hasCode(err, "ENOENT", "ENOTDIR")) return [];
        throw err;
      }
    },
    readFile: (path) => disk.readFile(path, "utf8"),
    writeFile: (path, content) => disk.writeFile(path, content),
    async mkdir(dir) {
      await disk.mkdir(dir, { recursive: true });
    },
  };
}

/** Narrows which skill folders a run's SkillStore sees; `roots` are the run's skill roots. */
export type SkillView = (fs: SkillFs, roots: string[]) => SkillFs;

const GENERATED_DIR = "generated";

/** Filters the listing of every root and of every `<root>/generated`; every other listing passes through. */
function filteredView(keep: (entry: string, generated: boolean) => boolean): SkillView {
  return (fs, roots) => ({
    ...fs,
    async readdir(dir) {
      const entries = await fs.readdir(dir);
      if (roots.includes(dir)) return entries.filter((entry) => keep(entry, false));
      if (roots.some((root) => dir === `${root}/${GENERATED_DIR}`)) return entries.filter((entry) => keep(entry, true));
      return entries;
    },
  });
}

/** Every skill folder except `name`, generated or not. */
export function withoutSkill(name: string): SkillView {
  return filteredView((entry) => entry !== name);
}

/** Only the human-written skill folder `name` in each root; no generated skill. */
export function onlySkill(name: string): SkillView {
  return filteredView((entry, generated) => !generated && entry === name);
}

export function createCacheFs(disk: DiskFs = nodeDisk): CacheFs {
  return {
    readFile: (path) => readOrNull(disk, path),
    async writeFile(path, content) {
      await disk.mkdir(dirname(path), { recursive: true });
      await disk.writeFile(path, content);
    },
  };
}

export function createEnvFileFs(disk: DiskFs = nodeDisk): EnvFileFs {
  return {
    read: (path) => readOrNull(disk, path),
    async write(path, content) {
      // A unique name created exclusively: a leftover or concurrent temp file is never reused,
      // so the content (it holds the API key) only ever lands in a fresh owner-only file.
      const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      await disk.mkdir(dirname(path), { recursive: true });
      try {
        await disk.writeFile(temp, content, { mode: OWNER_ONLY, flag: "wx" });
        await disk.rename(temp, path);
      } catch (err) {
        // EEXIST means the file is not ours; anything else may have left our temp file behind.
        if (!hasCode(err, "EEXIST")) await disk.unlink(temp).catch(() => {});
        throw err;
      }
      // The target may have existed with looser permissions before the rename; keep the result owner-only.
      await disk.chmod(path, OWNER_ONLY);
    },
  };
}

export function createAppendFile(disk: DiskFs = nodeDisk): (path: string, line: string) => Promise<void> {
  return async (path, line) => {
    await disk.mkdir(dirname(path), { recursive: true });
    await disk.appendFile(path, line);
  };
}

export type AppPaths = { dataDir: string; envFile: string; skillRoots: string[]; planCacheDir: string; runLogDir: string };

export function resolveAppPaths(env: Record<string, string | undefined>, cwd: string): AppPaths {
  const dataDir = resolve(cwd, env.RESUME_AGENT_DATA_DIR?.trim() || ".");
  // bin/resume-agent.js pins cwd to the package root, so <cwd>/skills holds the built-in skills.
  const builtInRoot = resolve(cwd, "skills");
  const userRoot = join(dataDir, "skills");
  return {
    dataDir,
    envFile: join(dataDir, ".env"),
    skillRoots: userRoot === builtInRoot ? [builtInRoot] : [builtInRoot, userRoot],
    planCacheDir: join(dataDir, "storage", "agent", "plan-cache"),
    runLogDir: join(dataDir, "storage", "agent", "runs"),
  };
}

export function defaultAppPaths(): AppPaths {
  return resolveAppPaths(process.env, process.cwd());
}

export function defaultLlmSettingsStore(): LlmSettingsStore {
  return new LlmSettingsStore(defaultAppPaths().envFile, createEnvFileFs(), process.env);
}

export function defaultDatabaseSettingsStore(): DatabaseSettingsStore {
  return new DatabaseSettingsStore(defaultAppPaths().envFile, createEnvFileFs(), process.env);
}

export type RunSetup = { runtime: AgentRuntime; bus: EventBus };

export function createRun(opts: {
  config: LlmConfig; flags: AgentFlags; paths: AppPaths; tools: ToolRegistry;
  policy?: GeneratedSkillPolicy; subscribers?: EventSubscriber[];
  resolveSubmission?: ConstructorParameters<typeof AgentRuntime>[0]["resolveSubmission"];
  /** Which skill folders the run sees; all of them when omitted. */
  skillView?: SkillView;
  llm?: LlmClient; disk?: DiskFs; log?: (line: string) => void;
}): RunSetup {
  const { config, flags, paths, tools, policy, subscribers = [], disk = nodeDisk } = opts;
  const skillFs = opts.skillView ? opts.skillView(createSkillFs(disk), paths.skillRoots) : createSkillFs(disk);
  const log = opts.log ?? ((line: string) => console.log(line));

  const bus = new EventBus({ capacity: flags.eventQueueCapacity });
  bus.subscribe(consoleSubscriber(log));
  if (flags.logResultMap) bus.subscribe(jsonlSubscriber(paths.runLogDir, createAppendFile(disk)));
  for (const subscriber of subscribers) bus.subscribe(subscriber);

  const baseLlm = opts.llm ?? createLlmClient(config);
  // One file per run, next to the event records; named by start time because the run id is not known yet.
  const llmLogPath = join(paths.runLogDir, `llm-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.jsonl`);
  const runtime = new AgentRuntime({
    llm: flags.logResultMap ? withLlmLog(baseLlm, llmLogPath, createAppendFile(disk)) : baseLlm,
    tools,
    skillStore: new SkillStore(paths.skillRoots, skillFs),
    planCache: new PlanCache(paths.planCacheDir, createCacheFs(disk)),
    bus,
    flags,
    log,
    generatedSkillPolicy: policy,
    resolveSubmission: opts.resolveSubmission,
  });
  return { runtime, bus };
}
