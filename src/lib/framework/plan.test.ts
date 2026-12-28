import { describe, it, expect } from "vitest";
import { MAX_PLAN_TASKS, planSchema, validatePlan } from "./plan";
import type { PlanTask } from "./types";

const task = (index: number, dependsOn: number[] = []): PlanTask => ({ index, title: `t${index}`, instruction: "do", dependsOn });

describe("validatePlan", () => {
  it("accepts a valid diamond-shaped plan", () => {
    expect(validatePlan({ tasks: [task(1), task(2), task(3, [1, 2]), task(4, [3])] })).toEqual([]);
  });

  it("rejects a dependency cycle", () => {
    expect(validatePlan({ tasks: [task(1, [2]), task(2, [1])] })).toEqual([{ code: "PLAN_DEPENDENCY_CYCLE", params: { tasks: "1, 2" } }]);
  });

  it("lists only the tasks left in the cycle", () => {
    const errors = validatePlan({ tasks: [task(1), task(2, [3]), task(3, [2])] });
    expect(errors).toEqual([{ code: "PLAN_DEPENDENCY_CYCLE", params: { tasks: "2, 3" } }]);
  });

  it("rejects a dependency on a task that does not exist", () => {
    expect(validatePlan({ tasks: [task(1, [5])] })).toEqual([
      { code: "PLAN_TASK_DEPENDS_ON_MISSING_TASK", params: { index: 1, dependency: 5 } },
    ]);
  });

  it("rejects indices that are not 1..n", () => {
    expect(validatePlan({ tasks: [task(1), task(3)] })).toEqual([
      { code: "PLAN_TASK_INDEX_MISSING", params: { total: 2, index: 2 } },
      { code: "PLAN_TASK_INDEX_OUT_OF_RANGE", params: { index: 3, total: 2 } },
    ]);
  });

  it("rejects an empty plan and a plan over the task limit", () => {
    expect(validatePlan({ tasks: [] })).toEqual([{ code: "PLAN_TASK_COUNT_OUT_OF_RANGE", params: { max: MAX_PLAN_TASKS, count: 0 } }]);
    const tooMany = Array.from({ length: MAX_PLAN_TASKS + 1 }, (_, i) => task(i + 1));
    expect(validatePlan({ tasks: tooMany }).map((e) => e.code)).toEqual(["PLAN_TASK_COUNT_OUT_OF_RANGE"]);
  });

  it("rejects self and duplicate dependencies", () => {
    expect(validatePlan({ tasks: [task(1, [1])] })).toEqual([{ code: "PLAN_TASK_DEPENDS_ON_ITSELF", params: { index: 1 } }]);
    expect(validatePlan({ tasks: [task(1), task(2, [1, 1])] })).toEqual([
      { code: "PLAN_TASK_DEPENDENCY_REPEATED", params: { index: 2, dependency: 1 } },
    ]);
  });

  it("skips cycle detection when an earlier check fails", () => {
    const errors = validatePlan({ tasks: [task(1, [2, 9]), task(2, [1])] });
    expect(errors.map((e) => e.code)).toEqual(["PLAN_TASK_DEPENDS_ON_MISSING_TASK"]);
  });
});

describe("planSchema", () => {
  it("parses a well-formed plan and rejects non-integer indices", () => {
    expect(planSchema.safeParse({ tasks: [task(1)] }).success).toBe(true);
    expect(planSchema.safeParse({ tasks: [{ ...task(1), index: 1.5 }] }).success).toBe(false);
  });

  it("rejects empty strings", () => {
    expect(planSchema.safeParse({ tasks: [{ ...task(1), title: "" }] }).success).toBe(false);
  });
});
