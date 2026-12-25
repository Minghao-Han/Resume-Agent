import { z } from "zod";
import {
  dependencyInputsOf, findGeneratedToolProblems, findTaintedDependencyProblems, type GeneratedSkillPolicy,
} from "./generatedPolicy";
import type { LlmClient } from "./llm";
import { findOutputSchemaProblem, GENERATED_NAME_PATTERN, stepSkillConfigSchema, type SkillSet, type StepSkill } from "./skill";
import { callStructuredTool, DEFAULT_MAX_ATTEMPTS, type ParseResult } from "./structuredCall";
import type { Tool } from "./tool";
import type { Plan, Usage } from "./types";

export const SUBMIT_RESOLUTION = "submit_resolution";
export const GENERATED_MAX_STEPS = 8;

export type Resolution = { bindings: Record<number, string>; generated: StepSkill[] };
export type ResolveInput = {
  plan: Plan; skills: SkillSet; tools: Tool[]; outputSkill: string; policy?: GeneratedSkillPolicy;
};

export class ResolutionError extends Error {
  constructor(public readonly problems: string[]) {
    super(`解析 skill 失败:${problems.join(";")}`);
    this.name = "ResolutionError";
  }
}

// `kind` and `generated` are not the model's to choose; resolveSkills sets them. Pinned tool arguments
// belong to human-written skill files only: omitted, so zod drops them if the model sends them anyway.
const submissionSchema = z.object({
  bindings: z.array(z.object({ index: z.number().int(), skill: z.string().min(1) })),
  generated: z.array(
    stepSkillConfigSchema.omit({ kind: true, generated: true, toolArgs: true }).extend({ prompt: z.string().min(1) }),
  ),
});

/** Returns every problem found; empty when the resolution may be used. Trusts nothing in it. */
export function validateResolution(resolution: Resolution, input: ResolveInput): string[] {
  const { plan, skills, tools, outputSkill, policy } = input;
  const problems: string[] = [];
  const generatedNames = new Set(resolution.generated.map((s) => s.name));
  const taskIndexes = new Set(plan.tasks.map((t) => t.index));
  const bindings = Object.entries(resolution.bindings).map(([index, skill]) => ({ index: Number(index), skill }));

  for (const task of plan.tasks) {
    if (resolution.bindings[task.index] === undefined) problems.push(`任务 ${task.index} 没有绑定 skill`);
  }
  for (const { index, skill } of bindings) {
    if (!taskIndexes.has(index)) problems.push(`绑定了不存在的任务 ${index}`);
    if (!skills.steps.has(skill) && !generatedNames.has(skill)) {
      problems.push(`任务 ${index} 绑定的 skill「${skill}」不存在`);
    }
  }
  const outputCount = bindings.filter((b) => b.skill === outputSkill).length;
  if (outputCount !== 1) {
    problems.push(`必须恰好有一个任务绑定到「${outputSkill}」,当前为 ${outputCount} 个`);
  }

  // Lower-cased: on a case-insensitive file system names differing only in case share a directory.
  const takenNames = new Set<string>(
    [
      ...skills.plans.keys(), ...skills.steps.keys(), ...skills.knowledge.keys(),
      ...(skills.planning ? [skills.planning.name] : []), outputSkill,
    ].map((name) => name.toLowerCase()),
  );
  const toolNames = new Set(tools.map((t) => t.name));
  const boundNames = new Set(bindings.map((b) => b.skill));
  const seenGenerated = new Set<string>();
  for (const skill of resolution.generated) {
    const label = `生成的 skill「${skill.name}」`;
    if (!GENERATED_NAME_PATTERN.test(skill.name)) {
      problems.push(`${label}名称不合法,只能用小写字母、数字、下划线和连字符,最长 64 个字符`);
    }
    if (takenNames.has(skill.name.toLowerCase())) problems.push(`${label}与已有 skill 重名`);
    if (seenGenerated.has(skill.name)) problems.push(`${label}重复生成`);
    seenGenerated.add(skill.name);
    if (skill.kind !== "step" || skill.generated !== true) problems.push(`${label}必须是生成的 step skill`);
    for (const name of skill.tools) {
      if (!toolNames.has(name)) problems.push(`${label}引用了不存在的工具「${name}」`);
    }
    problems.push(...findGeneratedToolProblems(skill, tools, policy));
    if (!Number.isInteger(skill.maxSteps) || skill.maxSteps < 1 || skill.maxSteps > GENERATED_MAX_STEPS) {
      problems.push(`${label}的 maxSteps 必须在 1 到 ${GENERATED_MAX_STEPS} 之间,当前为 ${skill.maxSteps}`);
    }
    for (const ref of skill.references) {
      if (!skills.knowledge.has(ref)) problems.push(`${label}引用了不存在的知识 skill「${ref}」`);
    }
    // Same check the loader applies: a generated skill that fails it would break every later load.
    const outputProblem = findOutputSchemaProblem(skill.output);
    if (outputProblem) problems.push(`${label}的结果格式${outputProblem}`);
    if (!boundNames.has(skill.name)) problems.push(`${label}没有被任何任务使用`);
  }

  // Skills saved by earlier runs are generated too, and bound by the same policy.
  const steps = [...skills.steps.values(), ...resolution.generated];
  problems.push(
    ...findTaintedDependencyProblems({
      plan, bindings: resolution.bindings, ...dependencyInputsOf(steps), tools, policy,
    }),
  );
  return problems;
}

function parseSubmission(args: unknown, input: ResolveInput): ParseResult<Resolution> {
  const parsed = submissionSchema.safeParse(args);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `参数格式不正确:${issue.path.join(".") || "(根)"} ${issue.message}`),
    };
  }
  const problems: string[] = [];
  const bindings: Record<number, string> = {};
  for (const { index, skill } of parsed.data.bindings) {
    if (bindings[index] !== undefined) problems.push(`任务 ${index} 被绑定了多次`);
    bindings[index] = skill;
  }
  const generated: StepSkill[] = parsed.data.generated.map((g) => ({ ...g, kind: "step", generated: true }));
  const resolution: Resolution = { bindings, generated };
  problems.push(...validateResolution(resolution, input));
  return problems.length === 0 ? { ok: true, value: resolution } : { ok: false, problems };
}

function systemPrompt(outputSkill: string, policy?: GeneratedSkillPolicy): string {
  const isolation = (policy?.isolate ?? []).map(
    ({ sink, source }) =>
      `- 生成的 skill 不能同时使用标签含「${sink}」和含「${source}」的工具;绑定到含「${sink}」类工具的生成 skill 的任务,不能直接或间接依赖使用「${source}」类工具的任务。`,
  );
  return [
    "你负责为 plan 里的每个任务指定一个 step skill。",
    "- 优先绑定已有的 step skill;只有没有合适的 skill 时,才生成新的 step skill(正文和全部配置,含结果格式)。",
    `- 生成的 skill 只能使用权限为 read 的工具,maxSteps 不超过 ${GENERATED_MAX_STEPS},名字不能与已有 skill 重复,只能用小写字母、数字、下划线和连字符,最长 64 个字符。`,
    ...isolation,
    `- 最终产出必须由「${outputSkill}」完成:恰好一个任务绑定到它。`,
    `- 完成后调用 ${SUBMIT_RESOLUTION} 提交结果。`,
  ].join("\n");
}

function userPrompt(input: ResolveInput): string {
  const steps = [...input.skills.steps.values()].map((s) => ({ name: s.name, description: s.description }));
  const tools = input.tools.map((t) => ({ name: t.name, description: t.description, access: t.access, tags: t.tags ?? [] }));
  const knowledge = [...input.skills.knowledge.values()].map((k) => ({ name: k.name, description: k.description }));
  return [
    `plan:\n${JSON.stringify(input.plan, null, 2)}`,
    `已有的 step skill:\n${JSON.stringify(steps, null, 2)}`,
    `可用的工具:\n${JSON.stringify(tools, null, 2)}`,
    `knowledge skill:\n${JSON.stringify(knowledge, null, 2)}`,
  ].join("\n\n");
}

export async function resolveSkills(
  input: ResolveInput,
  env: { llm: LlmClient; maxAttempts?: number },
): Promise<{ resolution: Resolution; usage: Usage }> {
  const { value, usage } = await callStructuredTool({
    llm: env.llm,
    tier: "standard",
    system: systemPrompt(input.outputSkill, input.policy),
    user: userPrompt(input),
    tool: {
      name: SUBMIT_RESOLUTION,
      description: "提交每个任务绑定的 skill 和新生成的 skill",
      // Input mode: fields with defaults (e.g. modelTier) stay optional for the model.
      parameters: z.toJSONSchema(submissionSchema, { io: "input" }) as Record<string, unknown>,
    },
    parse: (args) => parseSubmission(args, input),
    maxAttempts: env.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    toError: (problems) => new ResolutionError(problems),
  });
  return { resolution: value, usage };
}
