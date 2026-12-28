import { errorInfo } from "../errors";
import { wrapError } from "./wrapError";
import type { DepResult, Plan, PlanTask, ResultMap, TaskResult } from "./types";

export type ExecuteTask = (task: PlanTask, deps: DepResult[]) => Promise<TaskResult>;
export type ScheduleOptions = {
  maxConcurrency: number;
  onSkipped?: (task: PlanTask, result: TaskResult) => void;
};

function skippedResult(task: PlanTask, failedIndex: number): TaskResult {
  return {
    status: "skipped",
    title: task.title,
    skill: "",
    error: errorInfo("TASK_SKIPPED", { index: failedIndex }),
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    steps: 0,
  };
}

function crashedResult(task: PlanTask, error: unknown): TaskResult {
  return {
    status: "failed",
    title: task.title,
    skill: "",
    error: wrapError("TASK_CRASHED", error),
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    steps: 0,
  };
}

/**
 * Deterministic in-degree scheduler (no model calls). Runs tasks whose
 * dependencies all succeeded, up to maxConcurrency at once; a failed task
 * causes all its descendants to be skipped. Always resolves with a result
 * for every task. The plan must already have passed validatePlan.
 */
export function runSchedule(plan: Plan, execute: ExecuteTask, options: ScheduleOptions): Promise<ResultMap> {
  const limit = Math.max(1, options.maxConcurrency);
  const byIndex = new Map<number, PlanTask>(plan.tasks.map((t) => [t.index, t]));
  const inDegree = new Map<number, number>();
  const dependents = new Map<number, number[]>();
  for (const t of plan.tasks) {
    inDegree.set(t.index, t.dependsOn.length);
    for (const dep of t.dependsOn) dependents.set(dep, [...(dependents.get(dep) ?? []), t.index]);
  }

  const results: ResultMap = new Map();
  const ready: number[] = plan.tasks.filter((t) => t.dependsOn.length === 0).map((t) => t.index);
  let running = 0;

  return new Promise<ResultMap>((resolve) => {
    const skipDescendants = (failedIndex: number): void => {
      const stack = [...(dependents.get(failedIndex) ?? [])];
      const reached = new Set<number>();
      while (stack.length > 0) {
        const index = stack.pop()!;
        if (reached.has(index) || results.has(index)) continue;
        reached.add(index);
        stack.push(...(dependents.get(index) ?? []));
      }
      for (const index of [...reached].sort((a, b) => a - b)) {
        const task = byIndex.get(index)!;
        const result = skippedResult(task, failedIndex);
        results.set(index, result);
        try {
          options.onSkipped?.(task, result);
        } catch {
          // A throwing listener must not stall the schedule.
        }
      }
    };

    const finish = (task: PlanTask, result: TaskResult): void => {
      running--;
      results.set(task.index, result);
      if (result.status === "succeeded") {
        for (const dependent of dependents.get(task.index) ?? []) {
          const left = (inDegree.get(dependent) ?? 0) - 1;
          inDegree.set(dependent, left);
          if (left === 0 && !results.has(dependent)) ready.push(dependent);
        }
      } else {
        skipDescendants(task.index);
      }
      pump();
    };

    const pump = (): void => {
      ready.sort((a, b) => a - b); // always take the lowest index first
      while (running < limit && ready.length > 0) {
        const task = byIndex.get(ready.shift()!)!;
        running++;
        const deps: DepResult[] = task.dependsOn.map((i) => ({
          index: i,
          title: byIndex.get(i)?.title ?? "",
          output: results.get(i)?.output,
        }));
        let pending: Promise<TaskResult>;
        try {
          pending = execute(task, deps);
        } catch (error) {
          pending = Promise.reject(error);
        }
        pending.then(
          (result) => finish(task, result),
          (error: unknown) => finish(task, crashedResult(task, error)),
        );
      }
      if (running === 0 && ready.length === 0) resolve(results);
    };

    pump();
  });
}
