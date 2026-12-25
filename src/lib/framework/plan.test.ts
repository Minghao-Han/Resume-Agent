import { describe, it, expect } from "vitest";
import { MAX_PLAN_TASKS, planSchema, validatePlan } from "./plan";
import type { PlanTask } from "./types";

const task = (index: number, dependsOn: number[] = []): PlanTask => ({ index, title: `t${index}`, instruction: "do", dependsOn });

describe("validatePlan", () => {
  it("accepts a valid diamond-shaped plan", () => {
    expect(validatePlan({ tasks: [task(1), task(2), task(3, [1, 2]), task(4, [3])] })).toEqual([]);
  });

  it("rejects a dependency cycle", () => {
    expect(validatePlan({ tasks: [task(1, [2]), task(2, [1])] })).toEqual([expect.stringContaining("cycle")]);
  });

  it("lists only the tasks left in the cycle", () => {
    const errors = validatePlan({ tasks: [task(1), task(2, [3]), task(3, [2])] });
    expect(errors).toEqual([expect.stringContaining("2, 3")]);
  });

  it("rejects a dependency on a task that does not exist", () => {
    expect(validatePlan({ tasks: [task(1, [5])] })).toEqual([expect.stringContaining("5")]);
  });

  it("rejects indices that are not 1..n", () => {
    expect(validatePlan({ tasks: [task(1), task(3)] })).not.toEqual([]);
  });

  it("rejects an empty plan and a plan over the task limit", () => {
    expect(validatePlan({ tasks: [] })).not.toEqual([]);
    const tooMany = Array.from({ length: MAX_PLAN_TASKS + 1 }, (_, i) => task(i + 1));
    expect(validatePlan({ tasks: tooMany })).not.toEqual([]);
  });

  it("rejects self and duplicate dependencies", () => {
    expect(validatePlan({ tasks: [task(1, [1])] })).not.toEqual([]);
    expect(validatePlan({ tasks: [task(1), task(2, [1, 1])] })).not.toEqual([]);
  });

  it("skips cycle detection when an earlier check fails", () => {
    const errors = validatePlan({ tasks: [task(1, [2, 9]), task(2, [1])] });
    expect(errors.some((e) => e.includes("cycle"))).toBe(false);
    expect(errors).not.toEqual([]);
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
