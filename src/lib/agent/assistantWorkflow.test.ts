import { describe, it, expect, vi } from "vitest";
import type { RunResult, TaskResult } from "@/lib/framework";
import { runAssistant, type AssistantInput } from "./assistantWorkflow";

const output = { reply: "已把 analyze-jd 的模型档位改成 fast。" };

const task: TaskResult = {
  status: "succeeded", title: "assistant", skill: "assistant", output,
  durationMs: 12, inputTokens: 30, outputTokens: 20, steps: 3,
};

function run(over: Partial<RunResult> = {}): RunResult {
  return {
    runId: "r1", status: "succeeded", output, resultMap: new Map([[1, task]]),
    usage: { durationMs: 12, inputTokens: 30, outputTokens: 20 }, ...over,
  };
}

const input: AssistantInput = { message: "把 analyze-jd 改成快档模型", mentionedSkills: ["analyze-jd"], language: "English" };

describe("runAssistant", () => {
  it("runs the fixed assistant skill as a single task with the history", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(run());
    const history = [{ role: "user" as const, content: "上一轮" }];
    await runAssistant(input, history, { runtime: { runSingleTask } });
    expect(runSingleTask).toHaveBeenCalledWith("assistant", input, history);
  });

  it("returns the reply, the usage and the task summary", async () => {
    const result = await runAssistant(input, [], { runtime: { runSingleTask: async () => run() } });
    expect(result).toMatchObject({
      status: "succeeded", reply: output.reply, usage: { inputTokens: 30 }, tasks: [{ index: 1, skill: "assistant", status: "succeeded" }],
    });
  });

  it("passes on the error of a failed run", async () => {
    const failed = run({ status: "failed", output: undefined, error: { code: "MODEL_CALL_FAILED", params: { detail: "401" } } });
    const result = await runAssistant(input, [], { runtime: { runSingleTask: async () => failed } });
    expect(result).toMatchObject({ status: "failed", error: { code: "MODEL_CALL_FAILED", params: { detail: "401" } } });
  });

  it("fails instead of using an output without a reply", async () => {
    const result = await runAssistant(input, [], { runtime: { runSingleTask: async () => run({ output: { text: "x" } }) } });
    expect(result).toMatchObject({ status: "failed", error: { code: "ASSISTANT_OUTPUT_INVALID" } });
  });
});
