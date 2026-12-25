// The assistant drawer's skill tools (owner ruling D6: the drawer is the one path that may change skill files).
// They live in their own registry, built only for assistant runs: no generation, refinement or distill run can
// reference them. Path safety is enforced here, in code; results and errors are English (the model reads them).
import * as fsp from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { defineTool, ToolRegistry, type SkillFs, type Tool } from "@/lib/framework";
import { EXTRACT_SKILL } from "../distillWorkflow";
import { PLAN_NAME, REFINE_SKILL } from "../resumeWorkflow";
import {
  ASSISTANT_SKILL, CONFIG_FILE, GENERATED_DIR, loadCatalog, PROMPT_FILE, SKILL_NAME_PATTERN,
  type CatalogEntry, type SkillCatalog, type SkillProblem, type SkillRoots,
} from "../skillCatalog";

export const SKILL_TOOL_NAMES = ["list_skills", "read_skill", "write_skill", "delete_skill"];
/** Keeps read_skill's result (both files, JSON-escaped) under the framework's 20000-character tool-result limit. */
export const MAX_SKILL_MD_CHARS = 14_000;
export const MAX_SKILL_JSON_CHARS = 4_000;
/** Skills the app runs by their fixed name; deleting the last copy would break a page. */
const APP_SKILLS = [PLAN_NAME, REFINE_SKILL, EXTRACT_SKILL, ASSISTANT_SKILL];

/** The folder operations the skill tools need beyond SkillFs. */
export interface SkillDirFs {
  /** Rejects with code ENOENT when the path does not exist. */
  realpath(path: string): Promise<string>;
  /** Removes a folder and everything in it. */
  removeDir(path: string): Promise<void>;
}

export const nodeSkillDirFs: SkillDirFs = {
  realpath: (path) => fsp.realpath(path),
  removeDir: (path) => fsp.rm(path, { recursive: true }),
};

/** `resumeTools`: what every step skill other than the assistant's is checked against. */
export type SkillAdminDeps = { roots: SkillRoots; fs: SkillFs; dirs: SkillDirFs; resumeTools: Tool[] };

type Files = { [PROMPT_FILE]: string; [CONFIG_FILE]: string };
type Refusal = { error: string; problems?: string[]; dependents?: string[] };

const nameSchema = z.string().max(200).describe("The skill's name, which is also its folder name.");

const writeSchema = z.object({
  name: nameSchema,
  skillMd: z.string().min(1).max(MAX_SKILL_MD_CHARS).optional()
    .describe("The complete new SKILL.md text. Omit it to keep the current SKILL.md."),
  skillJson: z.record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= MAX_SKILL_JSON_CHARS, { message: `skillJson must be at most ${MAX_SKILL_JSON_CHARS} characters as JSON` })
    .optional()
    .describe("The complete new skill.json object. Omit it to keep the current skill.json."),
}).refine((args) => args.skillMd !== undefined || args.skillJson !== undefined, { message: "Give skillMd, skillJson or both" });

function hasCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === code;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The folder of `name` in the user root, or a refusal. Names follow the framework's rule, so no "..", "/" or ".". */
function userFolder(roots: SkillRoots, name: string): { folder: string } | Refusal {
  if (!SKILL_NAME_PATTERN.test(name) || name === GENERATED_DIR) {
    return { error: `"${name}" is not a valid skill name: use 1 to 64 lower-case letters, digits, "-" and "_", starting with a letter or digit; "${GENERATED_DIR}" is reserved.` };
  }
  const root = resolve(roots.user);
  const folder = join(root, name);
  if (relative(root, folder) !== name) return { error: "The path leaves the user skills folder." };
  return { folder };
}

async function realOrNull(dirs: SkillDirFs, path: string): Promise<string | null> {
  try {
    return await dirs.realpath(path);
  } catch (err) {
    if (hasCode(err, "ENOENT")) return null;
    throw err;
  }
}

/** Refuses a skill folder or skill file that is a link or resolves outside the user root. Missing paths pass. */
async function linkRefusal(deps: SkillAdminDeps, name: string): Promise<Refusal | null> {
  const root = resolve(deps.roots.user);
  const realRoot = await realOrNull(deps.dirs, root);
  if (realRoot === null) return null;
  const folder = join(root, name);
  const realFolder = await realOrNull(deps.dirs, folder);
  if (realFolder === null) return null;
  if (realFolder !== join(realRoot, name)) return { error: `The folder of skill "${name}" is a link or leaves the user skills folder; it is not changed.` };
  for (const file of [PROMPT_FILE, CONFIG_FILE]) {
    const realFile = await realOrNull(deps.dirs, join(folder, file));
    if (realFile !== null && realFile !== join(realRoot, name, file)) {
      return { error: `${file} of skill "${name}" is a link; it is not changed.` };
    }
  }
  return null;
}

/** The skill files as the loader would see them with the user root's folder `name` replaced (or removed: null). */
function withUserFolder(deps: SkillAdminDeps, name: string, files: Files | null): SkillFs {
  const root = deps.roots.user;
  const folder = `${root}/${name}`;
  return {
    ...deps.fs,
    async readdir(dir) {
      if (dir === folder) return files ? [PROMPT_FILE, CONFIG_FILE] : [];
      const entries = await deps.fs.readdir(dir);
      if (dir !== root) return entries;
      const others = entries.filter((entry) => entry !== name);
      return files ? [...others, name] : others;
    },
    async readFile(path) {
      if (files && path === `${folder}/${PROMPT_FILE}`) return files[PROMPT_FILE];
      if (files && path === `${folder}/${CONFIG_FILE}`) return files[CONFIG_FILE];
      return deps.fs.readFile(path);
    },
  };
}

function catalogOf(deps: SkillAdminDeps, assistantTools: Tool[], fs: SkillFs = deps.fs): Promise<SkillCatalog> {
  return loadCatalog(deps.roots, fs, { resume: deps.resumeTools, assistant: assistantTools });
}

function newProblems(before: SkillProblem[], after: SkillProblem[]): SkillProblem[] {
  const known = new Set(before.map((p) => p.problem));
  return after.filter((p) => !known.has(p.problem));
}

const isHuman = (entry: CatalogEntry) => entry.origin !== "generated";
const sameRoot = (roots: SkillRoots) => resolve(roots.user) === resolve(roots.builtIn);

function userEntry(catalog: SkillCatalog, deps: SkillAdminDeps, name: string): CatalogEntry | undefined {
  const folder = `${deps.roots.user}/${name}`;
  return catalog.entries.find((e) => isHuman(e) && e.folder === folder);
}

function builtInEntry(catalog: SkillCatalog, deps: SkillAdminDeps, name: string): CatalogEntry | undefined {
  if (sameRoot(deps.roots)) return undefined;
  const folder = `${deps.roots.builtIn}/${name}`;
  return catalog.entries.find((e) => e.origin === "built-in" && e.folder === folder);
}

async function readOrNull(fs: SkillFs, path: string): Promise<string | null> {
  try {
    return await fs.readFile(path);
  } catch {
    return null;
  }
}

function listSkills(deps: SkillAdminDeps, assistantTools: () => Tool[]): Tool {
  return defineTool({
    name: "list_skills",
    description:
      "List every skill of the app: name, kind, description, origin (built-in, user or generated), status (active; " +
      "replaced by another copy of the same name; broken) and the problems that would stop runs from starting.",
    access: "read",
    inputSchema: z.object({}),
    async execute() {
      try {
        const catalog = await catalogOf(deps, assistantTools());
        return {
          builtInFolder: deps.roots.builtIn,
          userFolder: deps.roots.user,
          userFolderIsBuiltIn: sameRoot(deps.roots),
          skills: catalog.entries.map((entry) => ({
            name: entry.name,
            kind: entry.skill?.kind ?? null,
            description: entry.skill && "description" in entry.skill ? entry.skill.description : "",
            origin: entry.origin,
            status: entry.status,
            problems: entry.loadError !== undefined
              ? [entry.loadError]
              : entry.status === "active" ? catalog.problems.filter((p) => p.skill === entry.name).map((p) => p.problem) : [],
          })),
        };
      } catch (err) {
        return { error: `The skills could not be listed: ${errorMessage(err)}` };
      }
    },
  });
}

function readSkill(deps: SkillAdminDeps, assistantTools: () => Tool[]): Tool<{ name: string }> {
  return defineTool({
    name: "read_skill",
    description: "Read one skill's files: the skill.json object and the SKILL.md text of the copy that runs use.",
    access: "read",
    inputSchema: z.object({ name: nameSchema }),
    async execute({ name }) {
      try {
        const catalog = await catalogOf(deps, assistantTools());
        const entry = catalog.entries.find((e) => e.name === name && e.status === "active") ??
          [...catalog.entries].reverse().find((e) => e.name === name);
        if (!entry) return { error: `There is no skill named "${name}".` };
        const skillMd = await readOrNull(deps.fs, `${entry.folder}/${PROMPT_FILE}`);
        const configText = (await readOrNull(deps.fs, `${entry.folder}/${CONFIG_FILE}`)) ?? "";
        let config: { skillJson: unknown } | { skillJsonText: string };
        try {
          config = { skillJson: JSON.parse(configText) };
        } catch {
          config = { skillJsonText: configText };
        }
        return {
          name: entry.name, origin: entry.origin, status: entry.status, folder: entry.folder, ...config, skillMd: skillMd ?? "",
          ...(entry.loadError !== undefined ? { loadError: entry.loadError } : {}),
        };
      } catch (err) {
        return { error: `The skill could not be read: ${errorMessage(err)}` };
      }
    },
  });
}

/** The would-be files: what is given, else the user root's current file, else the built-in copy's. */
async function nextFiles(
  deps: SkillAdminDeps, name: string, args: z.infer<typeof writeSchema>, builtIn: CatalogEntry | undefined,
): Promise<{ files: Files; changed: Array<keyof Files> } | Refusal> {
  const files: Partial<Files> = {};
  const changed: Array<keyof Files> = [];
  const given: Partial<Files> = {
    ...(args.skillMd !== undefined ? { [PROMPT_FILE]: args.skillMd } : {}),
    ...(args.skillJson !== undefined ? { [CONFIG_FILE]: `${JSON.stringify(args.skillJson, null, 2)}\n` } : {}),
  };
  for (const file of [PROMPT_FILE, CONFIG_FILE] as const) {
    const content = given[file] ?? (await readOrNull(deps.fs, `${deps.roots.user}/${name}/${file}`));
    if (content !== null && content !== undefined) {
      files[file] = content;
      if (given[file] !== undefined) changed.push(file);
      continue;
    }
    const copied = builtIn ? await readOrNull(deps.fs, `${builtIn.folder}/${file}`) : null;
    if (copied === null) return { error: `Skill "${name}" does not exist yet: a new skill needs both skillMd and skillJson.` };
    files[file] = copied;
    changed.push(file);
  }
  return { files: files as Files, changed };
}

function writeSkill(deps: SkillAdminDeps, assistantTools: () => Tool[]): Tool<z.infer<typeof writeSchema>> {
  return defineTool({
    name: "write_skill",
    description:
      "Create a skill or replace its SKILL.md and/or skill.json in the user skills folder. The skill is checked with " +
      "the loader's rules first; a skill that would not load, or that would break another skill, is not written and " +
      "the problems are returned. Returns the paths of the files written.",
    access: "write",
    inputSchema: writeSchema,
    async execute(args) {
      try {
        const target = userFolder(deps.roots, args.name);
        if ("error" in target) return target;
        if (args.skillJson !== undefined && args.skillJson.name !== args.name) {
          return { error: `In skill.json, "name" must be "${args.name}", the skill's folder name.` };
        }
        const link = await linkRefusal(deps, args.name);
        if (link) return link;

        const tools = assistantTools();
        const before = await catalogOf(deps, tools);
        const builtIn = builtInEntry(before, deps, args.name);
        const next = await nextFiles(deps, args.name, args, builtIn);
        if ("error" in next) return next;
        const after = await catalogOf(deps, tools, withUserFolder(deps, args.name, next.files));
        const written = userEntry(after, deps, args.name);
        if (written?.loadError !== undefined) {
          return { error: "The skill was not written because it would not load.", problems: [written.loadError] };
        }
        if (builtIn?.skill && written?.skill && builtIn.skill.kind !== written.skill.kind) {
          return { error: `The built-in skill "${args.name}" is a ${builtIn.skill.kind} skill; a ${written.skill.kind} skill of the same name would not replace it.` };
        }
        const problems = newProblems(before.problems, after.problems);
        if (problems.length > 0) {
          return { error: "The skill was not written because runs would refuse to start.", problems: problems.map((p) => p.problem) };
        }

        await deps.fs.mkdir(target.folder);
        const linkAfterMkdir = await linkRefusal(deps, args.name);
        if (linkAfterMkdir) return linkAfterMkdir;
        // SKILL.md first, as the framework saves generated skills: a folder without skill.json is not a skill.
        const paths: string[] = [];
        for (const file of [PROMPT_FILE, CONFIG_FILE] as const) {
          if (!next.changed.includes(file)) continue;
          const path = `${deps.roots.user}/${args.name}/${file}`;
          await deps.fs.writeFile(path, next.files[file]);
          paths.push(path);
        }
        const replacesBuiltIn = builtIn !== undefined;
        const note = sameRoot(deps.roots)
          ? "The user skills folder is the built-in skills folder, so the skill was edited in place."
          : replacesBuiltIn
            ? `The copy in the user skills folder replaces the built-in skill "${args.name}"; the built-in files are unchanged.`
            : "The skill is in the user skills folder.";
        return { ok: true, skill: args.name, written: paths, replacesBuiltIn, note };
      } catch (err) {
        return { error: `The skill could not be written: ${errorMessage(err)}` };
      }
    },
  });
}

function deleteSkill(deps: SkillAdminDeps, assistantTools: () => Tool[]): Tool<{ name: string }> {
  return defineTool({
    name: "delete_skill",
    description:
      "Delete a skill's folder from the user skills folder. Refused while another skill still needs it (the " +
      "dependents are named; delete them first) and for a skill the app runs by name when no other copy is left.",
    access: "write",
    inputSchema: z.object({ name: nameSchema }),
    async execute({ name }) {
      try {
        const target = userFolder(deps.roots, name);
        if ("error" in target) return target;
        const tools = assistantTools();
        const before = await catalogOf(deps, tools);
        const builtIn = builtInEntry(before, deps, name);
        if (!userEntry(before, deps, name)) {
          return builtIn
            ? { error: `Built-in skills cannot be deleted; there is no copy of "${name}" in the user skills folder.` }
            : { error: `There is no skill "${name}" in the user skills folder.` };
        }
        const after = await catalogOf(deps, tools, withUserFolder(deps, name, null));
        const problems = newProblems(before.problems, after.problems);
        if (problems.length > 0) {
          const dependents = [...new Set(problems.map((p) => p.skill))];
          return {
            error: `Skill "${name}" is still needed by ${dependents.map((d) => `"${d}"`).join(", ")}; it was not deleted.`,
            dependents, problems: problems.map((p) => p.problem),
          };
        }
        const stillThere = (n: string) => after.entries.some((e) => e.name === n && e.status === "active");
        if (APP_SKILLS.includes(name) && !stillThere(name)) {
          return { error: `The app runs "${name}" directly, so its last copy cannot be deleted.` };
        }
        const link = await linkRefusal(deps, name);
        if (link) return link;
        await deps.dirs.removeDir(target.folder);
        return {
          ok: true, deleted: target.folder,
          ...(builtIn ? { note: `The built-in skill "${name}" is used again.` } : {}),
        };
      } catch (err) {
        return { error: `The skill could not be deleted: ${errorMessage(err)}` };
      }
    },
  });
}

/** The registry of assistant runs: the four skill tools and nothing else. */
export function buildAssistantTools(deps: SkillAdminDeps): ToolRegistry {
  const registry = new ToolRegistry();
  const assistantTools = () => registry.list();
  for (const tool of [listSkills, readSkill, writeSkill, deleteSkill]) registry.register(tool(deps, assistantTools));
  return registry;
}
