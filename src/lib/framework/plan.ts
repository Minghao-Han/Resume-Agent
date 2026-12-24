import { z } from "zod";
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
export function validatePlan(plan: Plan): string[] {
  const { tasks } = plan;
  const n = tasks.length;

  if (n < 1 || n > MAX_PLAN_TASKS) {
    return [`任务数量必须在 1 到 ${MAX_PLAN_TASKS} 之间,当前为 ${n}`];
  }

  const indexErrors: string[] = [];
  const seen = new Set<number>();
  for (const t of tasks) {
    if (seen.has(t.index)) indexErrors.push(`任务序号 ${t.index} 重复`);
    seen.add(t.index);
  }
  for (let i = 1; i <= n; i++) {
    if (!seen.has(i)) indexErrors.push(`任务序号必须恰为 1 到 ${n},缺少 ${i}`);
  }
  for (const t of tasks) {
    if (t.index < 1 || t.index > n) indexErrors.push(`任务序号 ${t.index} 超出 1 到 ${n} 的范围`);
  }
  if (indexErrors.length > 0) return indexErrors;

  const depErrors: string[] = [];
  for (const t of tasks) {
    const deps = new Set<number>();
    for (const d of t.dependsOn) {
      if (d === t.index) depErrors.push(`任务 ${t.index} 不能依赖自身`);
      else if (!seen.has(d)) depErrors.push(`任务 ${t.index} 依赖的任务 ${d} 不存在`);
      if (deps.has(d)) depErrors.push(`任务 ${t.index} 重复依赖任务 ${d}`);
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
    return [`任务依赖中存在环,涉及任务 ${left}`];
  }
  return [];
}
