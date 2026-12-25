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
    if (resolution.bindings[task.index] === undefined) problems.push(`Task ${task.index} is not bound to a skill`);
  }
  for (const { index, skill } of bindings) {
    if (!taskIndexes.has(index)) problems.push(`A binding names task ${index}, which does not exist`);
    if (!skills.steps.has(skill) && !generatedNames.has(skill)) {
      problems.push(`Task ${index} is bound to skill "${skill}", which does not exist`);
    }
  }
  const outputCount = bindings.filter((b) => b.skill === outputSkill).length;
  if (outputCount !== 1) {
    problems.push(`Exactly one task must be bound to "${outputSkill}"; there are ${outputCount}`);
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
    const label = `Generated skill "${skill.name}"`;
    if (!GENERATED_NAME_PATTERN.test(skill.name)) {
      problems.push(`${label} has an invalid name: use only lower-case letters, digits, underscores and hyphens, at most 64 characters`);
    }
    if (takenNames.has(skill.name.toLowerCase())) problems.push(`${label} has the same name as an existing skill`);
    if (seenGenerated.has(skill.name)) problems.push(`${label} is generated more than once`);
    seenGenerated.add(skill.name);
    if (skill.kind !== "step" || skill.generated !== true) problems.push(`${label} must be a generated step skill`);
    for (const name of skill.tools) {
      if (!toolNames.has(name)) problems.push(`${label} refers to tool "${name}", which does not exist`);
    }
    problems.push(...findGeneratedToolProblems(skill, tools, policy));
    if (!Number.isInteger(skill.maxSteps) || skill.maxSteps < 1 || skill.maxSteps > GENERATED_MAX_STEPS) {
      problems.push(`${label} must have maxSteps between 1 and ${GENERATED_MAX_STEPS}; it is ${skill.maxSteps}`);
    }
    for (const ref of skill.references) {
      if (!skills.knowledge.has(ref)) problems.push(`${label} refers to knowledge skill "${ref}", which does not exist`);
    }
    // Same check the loader applies: a generated skill that fails it would break every later load.
    const outputProblem = findOutputSchemaProblem(skill.output);
    if (outputProblem) problems.push(`${label}: its output schema ${outputProblem}`);
    if (!boundNames.has(skill.name)) problems.push(`${label} is not used by any task`);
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
      problems: parsed.error.issues.map((issue) => `The arguments have the wrong format: ${issue.path.join(".") || "(root)"} ${issue.message}`),
    };
  }
  const problems: string[] = [];
  const bindings: Record<number, string> = {};
  for (const { index, skill } of parsed.data.bindings) {
    if (bindings[index] !== undefined) problems.push(`Task ${index} is bound more than once`);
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
      `- A generated skill may not use tools tagged "${sink}" together with tools tagged "${source}"; a task bound to a generated skill with "${sink}" tools may not depend, directly or indirectly, on a task that uses "${source}" tools.`,
  );
  return [
    "Your job is to assign one step skill to every task in the plan.",
    "- Prefer binding an existing step skill; generate a new step skill (its body and its full configuration, output schema included) only when no suitable skill exists.",
    `- A generated skill may only use tools whose access is read, its maxSteps may not exceed ${GENERATED_MAX_STEPS}, and its name must not repeat an existing skill's name and may use only lower-case letters, digits, underscores and hyphens, at most 64 characters.`,
    ...isolation,
    `- The final output must be produced by "${outputSkill}": exactly one task is bound to it.`,
    `- When you are done, call ${SUBMIT_RESOLUTION} to submit the result.`,
  ].join("\n");
}

function userPrompt(input: ResolveInput): string {
  const steps = [...input.skills.steps.values()].map((s) => ({ name: s.name, description: s.description }));
  const tools = input.tools.map((t) => ({ name: t.name, description: t.description, access: t.access, tags: t.tags ?? [] }));
  const knowledge = [...input.skills.knowledge.values()].map((k) => ({ name: k.name, description: k.description }));
  return [
    `plan:\n${JSON.stringify(input.plan, null, 2)}`,
    `Existing step skills:\n${JSON.stringify(steps, null, 2)}`,
    `Available tools:\n${JSON.stringify(tools, null, 2)}`,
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
      description: "Submit the skill bound to each task and the newly generated skills",
      // Input mode: fields with defaults (e.g. modelTier) stay optional for the model.
      parameters: z.toJSONSchema(submissionSchema, { io: "input" }) as Record<string, unknown>,
    },
    parse: (args) => parseSubmission(args, input),
    maxAttempts: env.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    toError: (problems) => new ResolutionError(problems),
  });
  return { resolution: value, usage };
}
