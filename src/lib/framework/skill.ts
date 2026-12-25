import { z } from "zod";
import { validatorFromJsonSchema } from "./jsonSchema";
import type { JsonSchema, ModelTier } from "./types";

export type StepSkill = {
  kind: "step"; name: string; description: string; tools: string[];
  modelTier: ModelTier; maxSteps: number; output: JsonSchema;
  references: string[]; generated: boolean; prompt: string;
  /** Per tool: top-level arguments fixed by the skill file, hidden from the model and merged over its call. */
  toolArgs?: Record<string, Record<string, unknown>>;
};
export type PlanSkill = { kind: "plan"; name: string; outputSkill: string; prompt: string };
export type KnowledgeSkill = { kind: "knowledge"; name: string; description: string; prompt: string };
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
  generated: z.boolean().default(false),
  toolArgs: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

const skillConfigSchema = z.discriminatedUnion("kind", [
  stepSkillConfigSchema,
  z.object({ kind: z.literal("plan"), name: z.string().min(1), outputSkill: z.string().min(1) }),
  z.object({ kind: z.literal("knowledge"), name: z.string().min(1), description: z.string() }),
  z.object({ kind: z.literal("planning"), name: z.string().min(1) }),
]);

export interface SkillFs {
  readdir(dir: string): Promise<string[]>; // [] when the path is missing or is not a directory
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  mkdir(dir: string): Promise<void>; // recursive
}

export class SkillLoadError extends Error {
  constructor(message: string) {
    super(message);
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
      throw new SkillLoadError(`生成的 skill 名称不合法:${skill.name}`);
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
      throw new SkillLoadError(`无法解析 ${configPath}:${errorMessage(e)}`);
    }
    const parsed = skillConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SkillLoadError(`${configPath} 格式不正确:${parsed.error.message}`);
    }
    const promptPath = `${dir}/${PROMPT_FILE}`;
    let prompt: string;
    try {
      prompt = await this.fs.readFile(promptPath);
    } catch (e) {
      throw new SkillLoadError(`无法读取 ${promptPath}:${errorMessage(e)}`);
    }
    const config = parsed.data;
    if (humanNames?.has(config.name)) return; // human skills win
    switch (config.kind) {
      case "step":
        set.steps.set(config.name, { ...config, generated: generated || config.generated, prompt });
        break;
      case "plan":
        set.plans.set(config.name, { ...config, prompt });
        break;
      case "knowledge":
        set.knowledge.set(config.name, { ...config, prompt });
        break;
      case "planning":
        set.planning = { ...config, prompt };
        break;
    }
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const FRAMEWORK_PROMPT_SUFFIX = [
  "When you are done, you must call the submit_result tool to submit the result; its arguments must match its schema.",
  "Before each tool call, first explain in one or two sentences why you are making it.",
  "Do not invent facts that are not in the tool results.",
].join("\n");

export function buildSystemPrompt(step: StepSkill, set: SkillSet): string {
  const parts = [step.prompt];
  for (const ref of step.references) {
    const knowledge = set.knowledge.get(ref);
    if (knowledge) parts.push(`## ${knowledge.name}\n${knowledge.prompt}`);
  }
  parts.push(FRAMEWORK_PROMPT_SUFFIX);
  return parts.join("\n\n");
}

/** The output schema becomes submit_result's function parameters, which must be an object schema. */
export function findOutputSchemaProblem(output: JsonSchema): string | null {
  if (output.type !== "object") return "must be a JSON Schema whose type is object";
  try {
    validatorFromJsonSchema(output);
    return null;
  } catch (e) {
    return `is invalid: ${errorMessage(e)}`;
  }
}

export function findSkillProblems(set: SkillSet, toolNames: string[]): string[] {
  const problems: string[] = [];
  for (const step of set.steps.values()) {
    for (const tool of step.tools) {
      if (!toolNames.includes(tool)) problems.push(`skill「${step.name}」引用了不存在的工具「${tool}」`);
    }
    for (const ref of step.references) {
      if (!set.knowledge.has(ref)) problems.push(`skill「${step.name}」引用了不存在的知识 skill「${ref}」`);
    }
    const outputProblem = findOutputSchemaProblem(step.output);
    if (outputProblem) problems.push(`skill「${step.name}」的结果格式有问题:${outputProblem}`);
  }
  for (const plan of set.plans.values()) {
    if (!set.steps.has(plan.outputSkill)) {
      problems.push(`plan skill「${plan.name}」的 outputSkill「${plan.outputSkill}」不存在`);
    }
  }
  return problems;
}
