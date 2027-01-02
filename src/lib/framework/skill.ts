import { z } from "zod";
import { AppError, errorDetail, errorInfo, type ErrorCode, type ErrorInfo, type ErrorParams } from "../errors";
import { validatorFromJsonSchema } from "./jsonSchema";
import type { JsonSchema, ModelTier } from "./types";

export type StepSkill = {
  kind: "step"; name: string; description: string; tools: string[];
  modelTier: ModelTier; maxSteps: number; output: JsonSchema;
  references: string[]; generated: boolean; prompt: string;
  /** Include referenced guides in the initial context when the task needs them for its first action. */
  inlineKnowledge?: boolean;
  /** Fields of the run input exposed as text. Tools still receive the full input. */
  inputFields?: string[];
  /** Keep dependency results available to the task while projecting their model-visible fields. */
  dependencyFields?: string[];
  /** Per tool: top-level arguments fixed by the skill file, hidden from the model and merged over its call. */
  toolArgs?: Record<string, Record<string, unknown>>;
};
export type PlanSkill = {
  kind: "plan"; name: string; outputSkill: string; prompt: string;
  /** Exact task binding and dependencies, in task-index order, for built-in workflows. */
  taskGraph?: { skill: string; dependsOn: number[] }[];
};
export type KnowledgeSkill = { kind: "knowledge"; name: string; description: string; readPrompt(): Promise<string> };
export type PlanningSkill = { kind: "planning"; name: string; prompt: string };
export type SkillSet = {
  planning: PlanningSkill | null;
  plans: Map<string, PlanSkill>; steps: Map<string, StepSkill>; knowledge: Map<string, KnowledgeSkill>;
};

/** skill.json of a step skill, without `prompt` (which lives in SKILL.md). */
export const stepSkillConfigSchema = z.object({
  kind: z.literal("step"),
  name: z.string().min(1),
  description: z.string(),
  tools: z.array(z.string()).default([]),
  modelTier: z.enum(["fast", "standard", "strong"]).default("standard"),
  maxSteps: z.number().int().positive().default(6),
  output: z.record(z.string(), z.unknown()),
  references: z.array(z.string()).default([]),
  inlineKnowledge: z.boolean().optional(),
  inputFields: z.array(z.string().min(1)).optional(),
  dependencyFields: z.array(z.string().min(1)).optional(),
  generated: z.boolean().default(false),
  toolArgs: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

const skillConfigSchema = z.discriminatedUnion("kind", [
  stepSkillConfigSchema,
  z.object({
    kind: z.literal("plan"), name: z.string().min(1), outputSkill: z.string().min(1),
    taskGraph: z.array(z.object({ skill: z.string().min(1), dependsOn: z.array(z.number().int().positive()) })).nonempty().optional(),
  }),
  z.object({ kind: z.literal("knowledge"), name: z.string().min(1), description: z.string() }),
  z.object({ kind: z.literal("planning"), name: z.string().min(1) }),
]);

export interface SkillFs {
  readdir(dir: string): Promise<string[]>; // [] when the path is missing or is not a directory
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  mkdir(dir: string): Promise<void>; // recursive
}

/** A skill folder that cannot be loaded or saved. Its `info` says which file and why. */
export class SkillLoadError extends AppError {
  constructor(code: ErrorCode, params: ErrorParams) {
    super(code, params);
    this.name = "SkillLoadError";
  }
}

const GENERATED_DIR = "generated";
const CONFIG_FILE = "skill.json";
const PROMPT_FILE = "SKILL.md";
/**
 * Generated names become directory names: lower-case only (so case-insensitive file systems cannot
 * merge two names) and at most 64 characters.
 */
export const GENERATED_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export class SkillStore {
  constructor(private readonly roots: string[], private readonly fs: SkillFs) {}

  async load(): Promise<SkillSet> {
    const set: SkillSet = { planning: null, plans: new Map(), steps: new Map(), knowledge: new Map() };
    for (const root of this.roots) {
      const entries = await this.fs.readdir(root);
      for (const entry of entries) {
        if (entry === GENERATED_DIR) continue;
        await this.loadDir(`${root}/${entry}`, set, null);
      }
    }
    // Generated skills load last and never shadow a human skill of any kind.
    const humanNames = new Set<string>([
      ...set.plans.keys(), ...set.steps.keys(), ...set.knowledge.keys(),
      ...(set.planning ? [set.planning.name] : []),
    ]);
    for (const root of this.roots) {
      const generated = await this.fs.readdir(`${root}/${GENERATED_DIR}`);
      for (const entry of generated) {
        await this.loadDir(`${root}/${GENERATED_DIR}/${entry}`, set, humanNames);
      }
    }
    return set;
  }

  async saveGenerated(skill: StepSkill): Promise<void> {
    if (!GENERATED_NAME_PATTERN.test(skill.name)) {
      throw new SkillLoadError("GENERATED_SKILL_NAME_INVALID", { skill: skill.name });
    }
    const root = this.roots[this.roots.length - 1];
    const dir = `${root}/${GENERATED_DIR}/${skill.name}`;
    const { prompt, ...config } = { ...skill, generated: true };
    await this.fs.mkdir(dir);
    // skill.json last: the loader ignores a directory without it, so a failure in between is harmless.
    await this.fs.writeFile(`${dir}/${PROMPT_FILE}`, prompt);
    await this.fs.writeFile(`${dir}/${CONFIG_FILE}`, JSON.stringify(config, null, 2));
  }

  private async loadDir(dir: string, set: SkillSet, humanNames: Set<string> | null): Promise<void> {
    const generated = humanNames !== null;
    const files = await this.fs.readdir(dir);
    if (!files.includes(CONFIG_FILE)) return; // not a skill directory
    const configPath = `${dir}/${CONFIG_FILE}`;
    let raw: unknown;
    try {
      raw = JSON.parse(await this.fs.readFile(configPath));
    } catch (e) {
      throw new SkillLoadError("SKILL_CONFIG_UNPARSABLE", { path: configPath, detail: errorDetail(e) });
    }
    const parsed = skillConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SkillLoadError("SKILL_CONFIG_INVALID", { path: configPath, detail: parsed.error.message });
    }
    const config = parsed.data;
    if (humanNames?.has(config.name)) return; // human skills win
    const readPrompt = () => this.readPrompt(`${dir}/${PROMPT_FILE}`);
    if (config.kind === "knowledge") {
      set.knowledge.set(config.name, { ...config, readPrompt });
      return;
    }
    const prompt = await readPrompt();
    switch (config.kind) {
      case "step":
        set.steps.set(config.name, { ...config, generated: generated || config.generated, prompt });
        break;
      case "plan":
        set.plans.set(config.name, { ...config, prompt });
        break;
      case "planning":
        set.planning = { ...config, prompt };
        break;
    }
  }

  private async readPrompt(path: string): Promise<string> {
    try {
      return await this.fs.readFile(path);
    } catch (e) {
      throw new SkillLoadError("SKILL_PROMPT_UNREADABLE", { path, detail: errorDetail(e) });
    }
  }
}

export type OutputSchemaProblem = { kind: "notObject" } | { kind: "invalid"; detail: string };

/** The output schema becomes submit_result's function parameters, which must be an object schema. */
export function findOutputSchemaProblem(output: JsonSchema): OutputSchemaProblem | null {
  if (output.type !== "object") return { kind: "notObject" };
  try {
    validatorFromJsonSchema(output);
    return null;
  } catch (e) {
    return { kind: "invalid", detail: errorDetail(e) };
  }
}

export function findSkillProblems(set: SkillSet, toolNames: string[]): ErrorInfo[] {
  const problems: ErrorInfo[] = [];
  for (const step of set.steps.values()) {
    for (const tool of step.tools) {
      if (!toolNames.includes(tool)) problems.push(errorInfo("SKILL_UNKNOWN_TOOL", { skill: step.name, tool }));
    }
    for (const ref of step.references) {
      if (!set.knowledge.has(ref)) problems.push(errorInfo("SKILL_UNKNOWN_KNOWLEDGE", { skill: step.name, knowledge: ref }));
    }
    const outputProblem = findOutputSchemaProblem(step.output);
    if (outputProblem?.kind === "notObject") problems.push(errorInfo("SKILL_OUTPUT_NOT_OBJECT", { skill: step.name }));
    if (outputProblem?.kind === "invalid") {
      problems.push(errorInfo("SKILL_OUTPUT_INVALID", { skill: step.name, detail: outputProblem.detail }));
    }
  }
  for (const plan of set.plans.values()) {
    if (!set.steps.has(plan.outputSkill)) {
      problems.push(errorInfo("PLAN_OUTPUT_SKILL_MISSING", { plan: plan.name, skill: plan.outputSkill }));
    }
  }
  return problems;
}
