import type { LlmClient } from "./llm";
import { toJsonSchema } from "./jsonSchema";
import { planSchema, validatePlan } from "./plan";
import { callStructuredTool, DEFAULT_MAX_ATTEMPTS, type ParseResult } from "./structuredCall";
import type { Plan, Usage } from "./types";

export const SUBMIT_PLAN = "submit_plan";
export { DEFAULT_MAX_ATTEMPTS };

export class PlanningError extends Error {
  constructor(public readonly problems: string[]) {
    super(`规划失败:${problems.join(";")}`);
    this.name = "PlanningError";
  }
}

function parsePlan(args: unknown): ParseResult<Plan> {
  const parsed = planSchema.safeParse(args);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `参数不符合 plan 格式:${issue.path.join(".") || "(根)"} ${issue.message}`),
    };
  }
  const problems = validatePlan(parsed.data);
  return problems.length === 0 ? { ok: true, value: parsed.data } : { ok: false, problems };
}

export async function createPlan(
  input: { planningPrompt: string; planPrompt: string },
  env: { llm: LlmClient; maxAttempts?: number },
): Promise<{ plan: Plan; usage: Usage }> {
  const { value, usage } = await callStructuredTool({
    llm: env.llm,
    tier: "strong",
    system: input.planningPrompt,
    user: `请为下面的流程制定 plan:\n\n${input.planPrompt}`,
    tool: { name: SUBMIT_PLAN, description: "提交制定好的 plan", parameters: toJsonSchema(planSchema) },
    parse: parsePlan,
    maxAttempts: env.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    toError: (problems) => new PlanningError(problems),
  });
  return { plan: value, usage };
}
