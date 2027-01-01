import { z } from "zod";
import { errorInfo, type ErrorInfo } from "../errors";
import type { PlanSkill } from "./skill";
import type { Plan } from "./types";

export const MAX_PLAN_TASKS = 12;

// Plain object/array/number/string schema so it converts cleanly to JSON Schema.
// Semantic rules live in validatePlan.
export const planSchema: z.ZodType<Plan> = z.object({
  tasks: z.array(
    z.object({
      index: z.number().int(),
      title: z.string().min(1),
      instruction: z.string().min(1),
      dependsOn: z.array(z.number().int()),
    }),
  ),
});

/** Returns all problems of the first failing check group; empty when valid. */
export function validatePlan(plan: Plan): ErrorInfo[] {
  const { tasks } = plan;
  const n = tasks.length;

  if (n < 1 || n > MAX_PLAN_TASKS) {
    return [errorInfo("PLAN_TASK_COUNT_OUT_OF_RANGE", { max: MAX_PLAN_TASKS, count: n })];
  }

  const indexErrors: ErrorInfo[] = [];
  const seen = new Set<number>();
  for (const t of tasks) {
    if (seen.has(t.index)) indexErrors.push(errorInfo("PLAN_TASK_INDEX_DUPLICATED", { index: t.index }));
    seen.add(t.index);
  }
  for (let i = 1; i <= n; i++) {
    if (!seen.has(i)) indexErrors.push(errorInfo("PLAN_TASK_INDEX_MISSING", { total: n, index: i }));
  }
  for (const t of tasks) {
    if (t.index < 1 || t.index > n) indexErrors.push(errorInfo("PLAN_TASK_INDEX_OUT_OF_RANGE", { index: t.index, total: n }));
  }
  if (indexErrors.length > 0) return indexErrors;

  const depErrors: ErrorInfo[] = [];
  for (const t of tasks) {
    const deps = new Set<number>();
    for (const d of t.dependsOn) {
      if (d === t.index) depErrors.push(errorInfo("PLAN_TASK_DEPENDS_ON_ITSELF", { index: t.index }));
      else if (!seen.has(d)) depErrors.push(errorInfo("PLAN_TASK_DEPENDS_ON_MISSING_TASK", { index: t.index, dependency: d }));
      if (deps.has(d)) depErrors.push(errorInfo("PLAN_TASK_DEPENDENCY_REPEATED", { index: t.index, dependency: d }));
      deps.add(d);
    }
  }
  if (depErrors.length > 0) return depErrors;

  // Kahn's algorithm: repeatedly remove tasks with no unresolved dependencies.
  const remaining = new Map(tasks.map((t) => [t.index, new Set(t.dependsOn)]));
  let progressed = true;
  while (progressed && remaining.size > 0) {
    progressed = false;
    for (const [index, deps] of [...remaining]) {
      if (deps.size === 0) {
        remaining.delete(index);
        for (const other of remaining.values()) other.delete(index);
        progressed = true;
      }
    }
  }
  if (remaining.size > 0) {
    const left = [...remaining.keys()].sort((a, b) => a - b).join(", ");
    return [errorInfo("PLAN_DEPENDENCY_CYCLE", { tasks: left })];
  }
  return [];
}

export function validateTaskGraph(plan: Plan, graph: PlanSkill["taskGraph"]): ErrorInfo[] {
  if (!graph) return [];
  if (plan.tasks.length !== graph.length) {
    return [errorInfo("PLAN_FORMAT_INVALID", { path: "tasks", detail: `Expected exactly ${graph.length} tasks.` })];
  }
  return plan.tasks.flatMap(({ index, dependsOn }) => {
    const expected = graph[index - 1]?.dependsOn;
    if (expected && dependsOn.length === expected.length && expected.every((dependency) => dependsOn.includes(dependency))) return [];
    return [errorInfo("PLAN_FORMAT_INVALID", {
      path: `task ${index} dependsOn`, detail: `Expected dependencies ${JSON.stringify(expected)}.`,
    })];
  });
}
