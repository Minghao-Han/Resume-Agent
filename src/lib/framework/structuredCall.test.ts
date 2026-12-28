import { describe, it, expect } from "vitest";
import { errorInfo, type ErrorInfo } from "../errors";
import type { LlmClient, LlmRequest, LlmResponse } from "./llm";
import { callStructuredTool } from "./structuredCall";

type ScriptedLlm = LlmClient & { requests: LlmRequest[] };

function scriptedLlm(responses: LlmResponse[]): ScriptedLlm {
  const requests: LlmRequest[] = [];
  let next = 0;
  return {
    requests,
    async complete(request) {
      requests.push({ ...request, messages: [...request.messages] });
      const response = responses[next++];
      if (!response) throw new Error("scripted LLM ran out of responses");
      return response;
    },
  };
}

function res(partial: Partial<LlmResponse>): LlmResponse {
  return { text: "", toolCalls: [], inputTokens: 1, outputTokens: 1, ...partial };
}

class TestError extends Error {
  constructor(public readonly problems: ErrorInfo[]) {
    super(problems.map((p) => p.code).join(";"));
  }
}

const BAD_VALUE = errorInfo("PLAN_TASK_DEPENDS_ON_ITSELF", { index: 1 });

function call(llm: LlmClient, maxAttempts: number) {
  return callStructuredTool({
    llm, tier: "fast", system: "S", user: "U",
    tool: { name: "submit", description: "d", parameters: { type: "object" } },
    parse: (args) => (args === "good" ? { ok: true, value: args } : { ok: false, problems: [BAD_VALUE] }),
    maxAttempts,
    toError: (problems) => new TestError(problems),
  });
}

describe("callStructuredTool", () => {
  it("answers calls to other tools with the problem list when the expected tool was not called", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [{ id: "o", name: "other", args: {} }] }),
      res({ toolCalls: [{ id: "s", name: "submit", args: "good" }] }),
    ]);
    const { value } = await call(llm, 3);
    expect(value).toBe("good");
    const reply = llm.requests[1].messages[3];
    expect(reply).toMatchObject({ role: "tool", toolCallId: "o" });
    expect(reply.content).toContain("Did not call submit");
  });

  it("treats maxAttempts below 1 as a single attempt", async () => {
    const llm = scriptedLlm([res({ toolCalls: [{ id: "s", name: "submit", args: "bad" }] })]);
    await expect(call(llm, 0)).rejects.toMatchObject({ problems: [BAD_VALUE] });
    expect(llm.requests).toHaveLength(1);
  });

  it("tells the model each problem in English and reports the last attempt's problems as codes", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [{ id: "a", name: "submit", args: "bad" }] }),
      res({ toolCalls: [{ id: "b", name: "submit", args: undefined, argsError: errorInfo("TOOL_ARGUMENTS_NOT_JSON", { detail: "Unexpected end" }) }] }),
      res({}),
    ]);
    await expect(call(llm, 3)).rejects.toMatchObject({
      problems: [{ code: "SUBMISSION_TOOL_NOT_CALLED", params: { tool: "submit" } }],
    });
    const feedback = llm.requests[2].messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(feedback).toEqual([
      "The submission is invalid. Fix it and call submit again:\n- Task 1 cannot depend on itself",
      "The submission is invalid. Fix it and call submit again:\n- The tool arguments are not valid JSON: Unexpected end",
    ]);
  });
});
