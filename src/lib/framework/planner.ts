import { AppError, errorInfo, type ErrorInfo } from "../errors";
import type { LlmClient } from "./llm";
import { toJsonSchema } from "./jsonSchema";
import { planSchema, validatePlan, validateTaskGraph } from "./plan";
import type { PlanSkill } from "./skill";
import { callStructuredTool, DEFAULT_MAX_ATTEMPTS, type ParseResult } from "./structuredCall";
import type { Plan, Usage } from "./types";

export const SUBMIT_PLAN = "submit_plan";

/** Planning failed; `problems` (the error's causes) are what was wrong with the last submission. */
export class PlanningError extends AppError {
  constructor(public readonly problems: ErrorInfo[]) {
    super("PLANNING_FAILED", { detail: "" }, { causes: problems });
    this.name = "PlanningError";
  }
}

function parsePlan(args: unknown, graph: PlanSkill["taskGraph"]): ParseResult<Plan> {
  const parsed = planSchema.safeParse(args);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) =>
        errorInfo("PLAN_FORMAT_INVALID", { path: issue.path.join(".") || "(root)", detail: issue.message }),
      ),
    };
  }
  const problems = validatePlan(parsed.data);
  if (problems.length > 0) return { ok: false, problems };
  const graphProblems = validateTaskGraph(parsed.data, graph);
  return graphProblems.length === 0 ? { ok: true, value: parsed.data } : { ok: false, problems: graphProblems };
}

/**
 * `planningInput` is the little of a run that the planner may see (the run input itself is never shown
 * to it); it follows the workflow as JSON.
 */
export async function createPlan(
  input: { planningPrompt: string; planPrompt: string; planningInput?: unknown; taskGraph?: PlanSkill["taskGraph"] },
  env: { llm: LlmClient; maxAttempts?: number },
): Promise<{ plan: Plan; usage: Usage }> {
  const { value, usage } = await callStructuredTool({
    llm: env.llm,
    tier: "strong",
    user: [
      `Task guidance:\n${input.planningPrompt}`,
      `Make a plan for the following workflow:\n\n${input.planPrompt}`,
      ...(input.planningInput === undefined ? [] : [`Planning input:\n${JSON.stringify(input.planningInput)}`]),
    ].join("\n\n"),
    tool: { name: SUBMIT_PLAN, description: "Submit the plan you made", parameters: toJsonSchema(planSchema) },
    parse: (args) => parsePlan(args, input.taskGraph),
    maxAttempts: env.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    toError: (problems) => new PlanningError(problems),
  });
  return { plan: value, usage };
}
