import { describe, it, expect, vi } from "vitest";
import type { RunResult, TaskResult } from "@/lib/framework";
import { EXTRACT_SKILL, runDistill, type DistillInput } from "./distillWorkflow";

const highlight = {
  title: "迁移消息队列", situation: "旧队列丢消息", task: "负责迁移", action: "迁到 Kafka", result: "不再丢消息",
  quantify: "", resumeBullet: "Migrated the queue to Kafka", tags: ["backend"], skills: ["Kafka"],
};
const output = { reply: "第 1 条缺少数字:迁移后每天少丢多少条消息?", highlights: [highlight] };

const task: TaskResult = {
  status: "succeeded", title: EXTRACT_SKILL, skill: EXTRACT_SKILL, output,
  durationMs: 12, inputTokens: 30, outputTokens: 20, steps: 1,
};

function run(over: Partial<RunResult> = {}): RunResult {
  return {
    runId: "r1", status: "succeeded", output, resultMap: new Map([[1, task]]),
    usage: { durationMs: 12, inputTokens: 30, outputTokens: 20 }, ...over,
  };
}

const input: DistillInput = {
  experience: { type: "intern", title: "后端实习", org: "Acme", rawInput: "把队列迁到了 Kafka" },
  message: "", currentHighlights: [], mentionedIndexes: [], language: "Chinese",
};

describe("runDistill", () => {
  it("runs the fixed extract-highlights skill as a single task with the history", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(run());
    const history = [{ role: "user" as const, content: "上一轮" }];
    await runDistill(input, history, { runtime: { runSingleTask } });
    expect(runSingleTask).toHaveBeenCalledWith("extract-highlights", input, history);
  });

  it("returns the reply, the highlights, the usage and the task summary", async () => {
    const result = await runDistill(input, [], { runtime: { runSingleTask: async () => run() } });
    expect(result).toMatchObject({
      status: "succeeded", reply: output.reply, highlights: [highlight],
      usage: { inputTokens: 30 }, tasks: [{ index: 1, skill: EXTRACT_SKILL, status: "succeeded" }],
    });
  });

  it("passes on the error of a failed run", async () => {
    const failed = run({ status: "failed", output: undefined, error: { code: "MODEL_CALL_FAILED", params: { detail: "401" } } });
    const result = await runDistill(input, [], { runtime: { runSingleTask: async () => failed } });
    expect(result).toMatchObject({ status: "failed", error: { code: "MODEL_CALL_FAILED", params: { detail: "401" } } });
  });

  it("fails instead of using an output that does not match the highlight shape", async () => {
    const bad = run({ output: { reply: "好", highlights: [{ ...highlight, tags: "backend" }] } });
    const result = await runDistill(input, [], { runtime: { runSingleTask: async () => bad } });
    expect(result).toMatchObject({ status: "failed", error: { code: "DISTILL_OUTPUT_INVALID" } });
    expect(result.highlights).toBeUndefined();
  });
});
