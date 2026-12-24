import type { LlmClient, LlmMessage } from "./llm";
import { toJsonSchema } from "./jsonSchema";
import { planSchema, validatePlan } from "./plan";
import type { Plan, Usage } from "./types";

export const SUBMIT_PLAN = "submit_plan";
export const DEFAULT_MAX_ATTEMPTS = 3;

export class PlanningError extends Error {
  constructor(public readonly problems: string[]) {
    super(`规划失败:${problems.join(";")}`);
    this.name = "PlanningError";
  }
}

function formatProblems(problems: string[]): string {
  return `plan 不合格,请修正后再次调用 ${SUBMIT_PLAN}:\n${problems.map((p) => `- ${p}`).join("\n")}`;
}

export async function createPlan(
  input: { planningPrompt: string; planPrompt: string },
  env: { llm: LlmClient; maxAttempts?: number },
): Promise<{ plan: Plan; usage: Usage }> {
  const maxAttempts = env.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const tools = [
    {
      name: SUBMIT_PLAN,
      description: "提交制定好的 plan",
      parameters: toJsonSchema(planSchema),
    },
  ];
  const messages: LlmMessage[] = [
    { role: "system", content: input.planningPrompt },
    { role: "user", content: `请为下面的流程制定 plan:\n\n${input.planPrompt}` },
  ];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let problems: string[] = [];

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const response = await env.llm.complete({ tier: "strong", messages: [...messages], tools, forceTool: SUBMIT_PLAN });
    usage.inputTokens += response.inputTokens;
    usage.outputTokens += response.outputTokens;

    const submitted = response.toolCalls.find((call) => call.name === SUBMIT_PLAN);
    let submittedProblems: string[];
    if (!submitted) {
      problems = [`没有调用 ${SUBMIT_PLAN} 提交 plan`];
      submittedProblems = problems;
    } else if (submitted.argsError) {
      problems = [submitted.argsError];
      submittedProblems = problems;
    } else {
      const parsed = planSchema.safeParse(submitted.args);
      if (!parsed.success) {
        problems = parsed.error.issues.map((issue) => `参数不符合 plan 格式:${issue.path.join(".") || "(根)"} ${issue.message}`);
      } else {
        problems = validatePlan(parsed.data);
        if (problems.length === 0) return { plan: parsed.data, usage };
      }
      submittedProblems = problems;
    }

    messages.push({ role: "assistant", content: response.text, toolCalls: response.toolCalls });
    if (response.toolCalls.length === 0) {
      messages.push({ role: "user", content: formatProblems(submittedProblems) });
    } else {
      for (const call of response.toolCalls) {
        messages.push({
          role: "tool",
          toolCallId: call.id,
          content: call === submitted ? formatProblems(submittedProblems) : `请只调用 ${SUBMIT_PLAN}`,
        });
      }
    }
  }
  throw new PlanningError(problems);
}
