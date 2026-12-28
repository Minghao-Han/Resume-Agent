import { describe, it, expect, vi } from "vitest";
import { errorInfo } from "../errors";
import { runSchedule, type ExecuteTask } from "./scheduler";
import type { DepResult, PlanTask, TaskResult } from "./types";

const ok = (output: unknown): TaskResult => ({
  status: "succeeded", title: "", skill: "s", output, durationMs: 1, inputTokens: 0, outputTokens: 0, steps: 1,
});
const task = (index: number, dependsOn: number[] = []): PlanTask => ({ index, title: `t${index}`, instruction: "do", dependsOn });
function deferred() {
  let resolve!: (r: TaskResult) => void;
  const promise = new Promise<TaskResult>((res) => { resolve = res; });
  return { promise, resolve };
}

describe("runSchedule", () => {
  it("passes each task the outputs of its declared dependencies only", async () => {
    const seen = new Map<number, DepResult[]>();
    const execute: ExecuteTask = async (t, deps) => { seen.set(t.index, deps); return ok(`out${t.index}`); };
    await runSchedule({ tasks: [task(1), task(2), task(3, [1])] }, execute, { maxConcurrency: 3 });
    expect(seen.get(3)).toEqual([{ index: 1, title: "t1", output: "out1" }]);
  });

  it("passes dependency outputs in the order of dependsOn", async () => {
    const seen = new Map<number, DepResult[]>();
    const execute: ExecuteTask = async (t, deps) => { seen.set(t.index, deps); return ok(t.index); };
    await runSchedule({ tasks: [task(1), task(2), task(3, [2, 1])] }, execute, { maxConcurrency: 3 });
    expect(seen.get(3)?.map((d) => d.index)).toEqual([2, 1]);
  });

  it("starts independent tasks concurrently up to the limit", async () => {
    const gates = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const execute: ExecuteTask = (t) => { started.push(t.index); return gates[t.index - 1].promise; };
    const done = runSchedule({ tasks: [task(1), task(2), task(3)] }, execute, { maxConcurrency: 2 });
    await Promise.resolve();
    expect(started).toEqual([1, 2]);
    gates[0].resolve(ok(1));
    await vi.waitFor(() => expect(started).toEqual([1, 2, 3]));
    gates[1].resolve(ok(2)); gates[2].resolve(ok(3));
    await done;
  });

  it("skips every descendant of a failed task and still runs unrelated tasks", async () => {
    const execute: ExecuteTask = async (t) =>
      t.index === 1 ? { ...ok(null), status: "failed", output: undefined, error: errorInfo("TASK_FAILED") } : ok(t.index);
    const skipped: number[] = [];
    const results = await runSchedule(
      { tasks: [task(1), task(2, [1]), task(3, [2]), task(4)] }, execute,
      { maxConcurrency: 3, onSkipped: (t) => skipped.push(t.index) },
    );
    expect([1, 2, 3, 4].map((i) => results.get(i)?.status)).toEqual(["failed", "skipped", "skipped", "succeeded"]);
    expect(results.get(3)?.error).toEqual({ code: "TASK_SKIPPED", params: { index: 1 } });
    expect(skipped).toEqual([2, 3]);
  });

  // Review Focus 2
  it("records a failure and finishes when execute rejects", async () => {
    const execute: ExecuteTask = async () => { throw new Error("crash"); };
    const results = await runSchedule({ tasks: [task(1), task(2, [1])] }, execute, { maxConcurrency: 1 });
    expect(results.get(1)).toMatchObject({ status: "failed", error: { code: "TASK_CRASHED", params: { detail: "crash" } } });
    expect(results.get(2)?.status).toBe("skipped");
  });

  it("skips a task with several failed ancestors once, citing the first failure", async () => {
    const execute: ExecuteTask = async (t) =>
      t.index <= 2 ? { ...ok(null), status: "failed", error: errorInfo("TASK_FAILED") } : ok(t.index);
    const onSkipped = vi.fn();
    const results = await runSchedule({ tasks: [task(1), task(2), task(3, [1, 2])] }, execute, { maxConcurrency: 1, onSkipped });
    expect(onSkipped).toHaveBeenCalledTimes(1);
    expect(results.get(3)?.error).toEqual({ code: "TASK_SKIPPED", params: { index: 1 } });
  });

  it("still settles when onSkipped throws", async () => {
    const execute: ExecuteTask = async () => ({ ...ok(null), status: "failed", error: errorInfo("TASK_FAILED") });
    const results = await runSchedule({ tasks: [task(1), task(2, [1])] }, execute, {
      maxConcurrency: 1,
      onSkipped: () => { throw new Error("listener"); },
    });
    expect(results.get(2)?.status).toBe("skipped");
  });

  it("starts ready tasks in ascending index order even if plan.tasks is unsorted", async () => {
    const started: number[] = [];
    const execute: ExecuteTask = async (t) => { started.push(t.index); return ok(t.index); };
    await runSchedule({ tasks: [task(3), task(1), task(2)] }, execute, { maxConcurrency: 1 });
    expect(started).toEqual([1, 2, 3]);
  });
});
