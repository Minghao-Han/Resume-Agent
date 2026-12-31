import { describe, it, expect } from "vitest";
import { errorInfo } from "../errors";
import type { LlmClient, LlmRequest, LlmResponse, LlmToolCall } from "./llm";
import { createPlan, PlanningError } from "./planner";

type ScriptedLlm = LlmClient & { requests: LlmRequest[] };

function scriptedLlm(responses: LlmResponse[]): ScriptedLlm {
  const requests: LlmRequest[] = [];
  let next = 0;
  return {
    requests,
    async complete(request) {
      // Snapshot: the planner keeps appending to the same message array.
      requests.push({ ...request, messages: [...request.messages] });
      const response = responses[next++];
      if (!response) throw new Error("scripted LLM ran out of responses");
      return response;
    },
  };
}

function res(partial: Partial<LlmResponse>): LlmResponse {
  return { text: "", toolCalls: [], inputTokens: 10, outputTokens: 5, ...partial };
}

function planCall(tasks: unknown, id = "p1"): LlmResponse {
  return res({ toolCalls: [{ id, name: "submit_plan", args: { tasks } }] });
}

const valid = [{ index: 1, title: "read", instruction: "read it", dependsOn: [] }];
const cyclic = [
  { index: 1, title: "a", instruction: "a", dependsOn: [2] },
  { index: 2, title: "b", instruction: "b", dependsOn: [1] },
];
const input = { planningPrompt: "HOW", planPrompt: "WHAT" };

describe("createPlan", () => {
  it("returns the plan the model submits", async () => {
    const llm = scriptedLlm([planCall(valid)]);
    const { plan } = await createPlan(input, { llm });
    expect(plan.tasks).toEqual(valid);
    expect(llm.requests[0]).toMatchObject({ tier: "strong", forceTool: "submit_plan" });
    expect(llm.requests[0].messages[0].content).not.toContain("HOW");
    expect(llm.requests[0].messages[1]).toMatchObject({ role: "user", content: expect.stringContaining("HOW") });
    expect(JSON.stringify(llm.requests[0].messages[1])).toContain("WHAT");
  });

  it("shows the planner the planning input after the workflow, and nothing more when there is none", async () => {
    const llm = scriptedLlm([planCall(valid), planCall(valid)]);
    await createPlan({ ...input, planningInput: { language: "English" } }, { llm });
    await createPlan(input, { llm });
    const [withInput, without] = llm.requests.map((r) => r.messages[1].content);
    expect(without).toBe("Task guidance:\nHOW\n\nMake a plan for the following workflow:\n\nWHAT");
    expect(withInput).toBe(`${without}\n\nPlanning input:\n{\n  "language": "English"\n}`);
  });

  it("feeds validation problems back and retries", async () => {
    const llm = scriptedLlm([planCall(cyclic), planCall(valid)]);
    const { plan } = await createPlan(input, { llm });
    expect(plan.tasks).toEqual(valid);
    expect(JSON.stringify(llm.requests[1].messages)).toContain("cycle");
  });

  it("gives up after the maximum number of attempts", async () => {
    const llm = scriptedLlm([planCall(cyclic), planCall(cyclic), planCall(cyclic)]);
    const error = await createPlan(input, { llm }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanningError);
    expect((error as PlanningError).info).toEqual({
      code: "PLANNING_FAILED", params: { detail: "" }, causes: [{ code: "PLAN_DEPENDENCY_CYCLE", params: { tasks: "1, 2" } }],
    });
    expect(llm.requests).toHaveLength(3);
  });

  it("answers every tool call of a failed attempt with a tool message", async () => {
    const calls: LlmToolCall[] = [
      { id: "a", name: "submit_plan", args: { tasks: cyclic } },
      { id: "b", name: "other", args: {} },
    ];
    const llm = scriptedLlm([res({ toolCalls: calls }), planCall(valid)]);
    await createPlan(input, { llm });
    const messages = llm.requests[1].messages;
    expect(messages[2]).toMatchObject({ role: "assistant", toolCalls: calls });
    expect(messages.slice(3).map((m) => (m.role === "tool" ? m.toolCallId : m.role))).toEqual(["a", "b"]);
  });

  it("retries with a user message when the model calls no tool", async () => {
    const llm = scriptedLlm([res({ text: "no plan" }), planCall(valid)]);
    await createPlan(input, { llm });
    const messages = llm.requests[1].messages;
    expect(messages[2]).toMatchObject({ role: "assistant", content: "no plan" });
    expect(messages[3].role).toBe("user");
  });

  it("treats args that fail the plan schema or carry argsError as failed attempts", async () => {
    const llm = scriptedLlm([
      planCall([{ index: 1 }]),
      res({ toolCalls: [{ id: "x", name: "submit_plan", args: undefined, argsError: errorInfo("TOOL_ARGUMENTS_NOT_JSON", { detail: "Unexpected end" }) }] }),
      planCall(valid),
    ]);
    const { plan } = await createPlan(input, { llm });
    expect(plan.tasks).toEqual(valid);
    expect(JSON.stringify(llm.requests[2].messages)).toContain("The tool arguments are not valid JSON: Unexpected end");
  });

  it("sums usage over all attempts", async () => {
    const llm = scriptedLlm([planCall(cyclic), planCall(valid)]);
    const { usage } = await createPlan(input, { llm });
    expect(usage).toEqual({ inputTokens: 20, outputTokens: 10 });
  });

  it("lets model errors propagate", async () => {
    const llm: LlmClient = {
      async complete() {
        throw new Error("boom");
      },
    };
    await expect(createPlan(input, { llm })).rejects.toThrow("boom");
  });
});
