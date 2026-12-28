// Every skill folder of the app's skill roots, loaded one by one with the framework's own loader, with the
// problems that would make a run refuse to start. Used by the assistant's skill tools (and the @-mention list).
// Messages are English: the assistant model reads them.
import { z } from "zod";
import {
  SkillStore,
  type KnowledgeSkill, type PlanningSkill, type PlanSkill, type SkillFs, type SkillSet, type StepSkill, type Tool,
} from "@/lib/framework";
import { errorInfoSchema, type ErrorInfo } from "@/lib/errors";

/** The assistant drawer's step skill. It is the only skill that uses the skill tools, and only its runs see it. */
export const ASSISTANT_SKILL = "assistant";
/** The framework's rule for a skill folder name (GENERATED_NAME_PATTERN in framework/skill.ts, not exported). */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const GENERATED_DIR = "generated";
export const CONFIG_FILE = "skill.json";
export const PROMPT_FILE = "SKILL.md";

export type AnySkill = PlanningSkill | PlanSkill | StepSkill | KnowledgeSkill;
export type SkillOrigin = "built-in" | "user" | "generated";
/** The built-in root comes first, the user root last; they are the same folder in development. */
export type SkillRoots = { builtIn: string; user: string };
/** `replaced`: another folder's skill of the same name and kind is the one runs use. */
export type CatalogEntry = {
  name: string; folder: string; origin: SkillOrigin; status: "active" | "replaced" | "broken";
  skill: AnySkill | null; loadError?: string;
};
export type SkillProblem = { skill: string; problem: string };
export type SkillCatalog = { entries: CatalogEntry[]; set: SkillSet; problems: SkillProblem[] };
/** `assistant`: the tools the assistant skill is checked against; every other step skill is checked against `resume`. */
export type CatalogTools = { resume: Tool[]; assistant: Tool[] };

export function skillRootsOf(roots: string[]): SkillRoots {
  return { builtIn: roots[0], user: roots[roots.length - 1] };
}

function rootList(roots: SkillRoots): string[] {
  return roots.user === roots.builtIn ? [roots.builtIn] : [roots.builtIn, roots.user];
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function onlySkillIn(set: SkillSet): AnySkill | null {
  return set.planning ?? [...set.plans.values(), ...set.steps.values(), ...set.knowledge.values()][0] ?? null;
}

/** The framework's SkillStore restricted to one folder, so one broken folder does not hide the others. */
function singleFolderFs(fs: SkillFs, root: string, name: string, generated: boolean): SkillFs {
  return {
    ...fs,
    async readdir(dir) {
      if (dir === root) return generated ? [] : [name];
      if (dir === `${root}/${GENERATED_DIR}`) return generated ? [name] : [];
      return fs.readdir(dir);
    },
  };
}

type Loaded = { skill: AnySkill } | { loadError: string };

function firstDetail(info: ErrorInfo): string | undefined {
  const detail = info.params?.detail;
  if (typeof detail === "string" && detail !== "") return detail;
  for (const cause of info.causes ?? []) {
    const found = firstDetail(cause);
    if (found) return found;
  }
  return undefined;
}

/**
 * The untranslated technical text (the zod message) of a framework load error: the `detail` parameter of
 * the error's code, or of the first cause that has one. Undefined for an error that carries no code.
 */
function technicalDetail(err: unknown): string | undefined {
  const parsed = errorInfoSchema.safeParse((err as { info?: unknown } | null)?.info);
  return parsed.success ? firstDetail(parsed.data) : undefined;
}

/** The framework's loader decides; JSON and SKILL.md are read first only so that the reason can be told in English. */
async function loadFolder(fs: SkillFs, root: string, name: string, generated: boolean): Promise<Loaded | null> {
  const folder = generated ? `${root}/${GENERATED_DIR}/${name}` : `${root}/${name}`;
  const files = await fs.readdir(folder);
  if (!files.includes(CONFIG_FILE)) return null; // not a skill folder
  try {
    JSON.parse(await fs.readFile(`${folder}/${CONFIG_FILE}`));
  } catch (err) {
    return { loadError: `skill.json is not valid JSON: ${errorMessage(err)}` };
  }
  try {
    await fs.readFile(`${folder}/${PROMPT_FILE}`);
  } catch {
    return { loadError: "SKILL.md cannot be read" };
  }
  try {
    const skill = onlySkillIn(await new SkillStore([root], singleFolderFs(fs, root, name, generated)).load());
    return skill ? { skill } : null;
  } catch (err) {
    const detail = technicalDetail(err);
    return { loadError: `skill.json does not match the skill format${detail ? `: ${detail}` : ""}` };
  }
}

async function scan(roots: SkillRoots, fs: SkillFs): Promise<CatalogEntry[]> {
  const entries: CatalogEntry[] = [];
  const add = async (root: string, name: string, generated: boolean) => {
    const loaded = await loadFolder(fs, root, name, generated);
    if (!loaded) return;
    const folder = generated ? `${root}/${GENERATED_DIR}/${name}` : `${root}/${name}`;
    const origin: SkillOrigin = generated ? "generated" : root === roots.builtIn ? "built-in" : "user";
    entries.push("skill" in loaded
      ? { name: loaded.skill.name, folder, origin, status: "active", skill: loaded.skill }
      : { name, folder, origin, status: "broken", skill: null, loadError: loaded.loadError });
  };
  for (const root of rootList(roots)) {
    for (const name of await fs.readdir(root)) if (name !== GENERATED_DIR) await add(root, name, false);
  }
  for (const root of rootList(roots)) {
    for (const name of await fs.readdir(`${root}/${GENERATED_DIR}`)) await add(root, name, true);
  }
  return entries;
}

/** The set a run loads, built as SkillStore.load builds it: later roots win within a kind, generated skills never shadow. */
function effectiveSet(entries: CatalogEntry[]): SkillSet {
  const set: SkillSet = { planning: null, plans: new Map(), steps: new Map(), knowledge: new Map() };
  const place = (skill: AnySkill) => {
    if (skill.kind === "planning") set.planning = skill;
    else if (skill.kind === "plan") set.plans.set(skill.name, skill);
    else if (skill.kind === "step") set.steps.set(skill.name, skill);
    else set.knowledge.set(skill.name, skill);
  };
  for (const entry of entries) if (entry.skill && entry.origin !== "generated") place(entry.skill);
  const humanNames = new Set([...set.plans.keys(), ...set.steps.keys(), ...set.knowledge.keys(), ...(set.planning ? [set.planning.name] : [])]);
  for (const entry of entries) if (entry.skill && entry.origin === "generated" && !humanNames.has(entry.skill.name)) place(entry.skill);
  return set;
}

function isUsed(skill: AnySkill, set: SkillSet): boolean {
  if (skill.kind === "planning") return set.planning === skill;
  if (skill.kind === "plan") return set.plans.get(skill.name) === skill;
  if (skill.kind === "step") return set.steps.get(skill.name) === skill;
  return set.knowledge.get(skill.name) === skill;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function outputProblem(step: StepSkill): string | null {
  if (step.output.type !== "object") return `Skill "${step.name}": its output must be a JSON Schema whose type is "object"`;
  try {
    z.fromJSONSchema(step.output as Parameters<typeof z.fromJSONSchema>[0]);
    return null;
  } catch (err) {
    return `Skill "${step.name}": its output schema is invalid: ${errorMessage(err)}`;
  }
}

/** The same checks as the framework's toolArgs check (framework/toolArgs.ts), worded in English. */
function toolArgProblems(step: StepSkill, tools: Tool[]): string[] {
  if (!step.toolArgs) return [];
  if (step.generated) return [`Generated skill "${step.name}" may not pin tool arguments`];
  const problems: string[] = [];
  for (const [toolName, pinned] of Object.entries(step.toolArgs)) {
    if (!step.tools.includes(toolName)) {
      problems.push(`Skill "${step.name}" pins arguments for tool "${toolName}", which is not in its tools`);
      continue;
    }
    const tool = tools.find((t) => t.name === toolName);
    if (!tool) continue; // reported as an unknown tool
    const schema = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>;
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    const parsed = tool.inputSchema.safeParse(pinned);
    const rejected = new Set(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path[0]));
    for (const key of Object.keys(pinned)) {
      if (!Object.hasOwn(properties, key)) {
        problems.push(`Skill "${step.name}" pins argument "${key}" that tool "${toolName}" does not have`);
      } else if (rejected.has(key)) {
        problems.push(`Skill "${step.name}" pins argument "${key}" of tool "${toolName}" to a value the tool does not accept`);
      }
    }
  }
  return problems;
}

/** Every reason a run would refuse to start with this set (framework/skill.ts findSkillProblems, toolArgs, planning). */
function findProblems(set: SkillSet, tools: CatalogTools): SkillProblem[] {
  const problems: SkillProblem[] = [];
  for (const step of set.steps.values()) {
    const available = step.name === ASSISTANT_SKILL ? tools.assistant : tools.resume;
    const add = (problem: string) => problems.push({ skill: step.name, problem });
    for (const tool of step.tools) {
      if (!available.some((t) => t.name === tool)) add(`Skill "${step.name}" uses tool "${tool}", which does not exist`);
    }
    for (const ref of step.references) {
      if (!set.knowledge.has(ref)) add(`Skill "${step.name}" refers to knowledge skill "${ref}", which does not exist`);
    }
    const output = outputProblem(step);
    if (output) add(output);
    toolArgProblems(step, available).forEach(add);
  }
  for (const plan of set.plans.values()) {
    if (!set.steps.has(plan.outputSkill)) {
      problems.push({ skill: plan.name, problem: `Plan skill "${plan.name}" names output skill "${plan.outputSkill}", which is not a step skill` });
    }
    if (!set.planning) problems.push({ skill: plan.name, problem: `Plan skill "${plan.name}" needs a planning skill, and there is none` });
  }
  return problems;
}

export async function loadCatalog(roots: SkillRoots, fs: SkillFs, tools: CatalogTools): Promise<SkillCatalog> {
  const scanned = await scan(roots, fs);
  const set = effectiveSet(scanned);
  const entries = scanned.map((entry): CatalogEntry => (
    entry.skill && !isUsed(entry.skill, set) ? { ...entry, status: "replaced" } : entry
  ));
  return { entries, set, problems: findProblems(set, tools) };
}

/** The names the drawer offers for @-mention: every skill a run would load, and every broken one, once each. */
export function mentionableSkillNames(catalog: SkillCatalog): string[] {
  const names = catalog.entries.filter((entry) => entry.status !== "replaced").map((entry) => entry.name);
  return [...new Set(names)].sort();
}
