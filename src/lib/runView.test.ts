import { describe, it, expect } from "vitest";
import { z } from "zod";
import type { GenerationResult, WireEvent } from "./generationEvents";
import { createTranslator } from "./i18n/translate";
import { createRunViewReducer, initialRunView, phaseLabel, reduceRunView, type RunView } from "./runView";

const t = createTranslator("zh");

let nextSeq = 0;
function ev(type: WireEvent["type"], data: object, taskIndex?: number, seq?: number): WireEvent {
  nextSeq += 1;
  return {
    type, seq: seq ?? nextSeq, ts: "t", ...(taskIndex === undefined ? {} : { taskIndex }),
    data: data as Record<string, unknown>,
  };
}

function fold(events: WireEvent[], from: RunView = initialRunView): RunView {
  return events.reduce(reduceRunView, from);
}

const failedResult: GenerationResult = {
  status: "failed", error: { code: "PLANNING_TIMED_OUT" }, pageCount: null, fillRatio: null,
  usage: { durationMs: 1, inputTokens: 0, outputTokens: 0 }, tasks: [],
};
const succeededResult: GenerationResult = { ...failedResult, status: "succeeded", error: undefined };

const plan = { tasks: [
  { index: 1, title: "读取 JD", instruction: "i", dependsOn: [] },
  { index: 2, title: "生成简历", instruction: "i", dependsOn: [1] },
] };

describe("reduceRunView", () => {
  it("enters planning when a plan run starts", () => {
    expect(fold([ev("RUN_STARTED", { plan: "resume-generation" })]).phase).toBe("planning");
  });

  // D1: a single-task run has no planning stage.
  it("skips planning when a single-task run starts", () => {
    const view = fold([ev("RUN_STARTED", { skill: "refine-resume" })]);
    expect(phaseLabel(view, t)).not.toBe("正在规划…");
  });

  it("lists the plan's tasks as pending", () => {
    const view = fold([ev("RUN_STARTED", { plan: "resume-generation" }), ev("PLAN_READY", { plan, fromCache: true })]);
    expect(view).toMatchObject({ phase: "resolving", fromCache: true });
    expect(view.tasks.map((t) => [t.index, t.title, t.status])).toEqual([[1, "读取 JD", "pending"], [2, "生成简历", "pending"]]);
  });

  it("names the skills and marks generated ones", () => {
    const view = fold([ev("PLAN_READY", { plan, fromCache: false }),
      ev("SKILLS_RESOLVED", { bindings: { 1: "read-jd", 2: "research-company" }, generated: ["research-company"] })]);
    expect(view.phase).toBe("running");
    expect(view.tasks.map((t) => [t.skill, t.generated])).toEqual([["read-jd", false], ["research-company", true]]);
  });

  it("records a task's steps and its completion", () => {
    const view = fold([ev("PLAN_READY", { plan, fromCache: false }),
      ev("TASK_STARTED", { title: "读取 JD", skill: "read-jd", modelTier: "fast" }, 1),
      ev("AGENT_THINKING", { text: "先抓取链接" }, 1),
      ev("TOOL_INVOKED", { tool: "fetch_url", args: '{"url":"https://x"}' }, 1),
      ev("TOOL_OBSERVATION", { tool: "fetch_url", isError: true, result: "内网地址" }, 1),
      ev("TASK_COMPLETED", { status: "failed", error: { code: "TASK_STEPS_EXHAUSTED" }, steps: 4, durationMs: 900, inputTokens: 10, outputTokens: 5 }, 1)]);
    expect(view.tasks[0]).toMatchObject({ status: "failed", error: { code: "TASK_STEPS_EXHAUSTED" }, durationMs: 900 });
    expect(view.tasks[0].entries.map((e) => [e.kind, e.isError ?? false])).toEqual(
      [["thinking", false], ["tool", false], ["observation", true]]);
  });

  it("marks a task that was skipped without ever starting", () => {
    const view = fold([ev("PLAN_READY", { plan, fromCache: false }),
      ev("TASK_COMPLETED", { status: "skipped", error: { code: "TASK_SKIPPED", params: { index: 1 } }, steps: 0, durationMs: 0, inputTokens: 0, outputTokens: 0 }, 2)]);
    expect(view.tasks[1]).toMatchObject({ status: "skipped", error: { code: "TASK_SKIPPED", params: { index: 1 } } });
  });

  it("shows a single-task run that has no plan", () => {
    const view = fold([ev("RUN_STARTED", { skill: "refine-resume" }),
      ev("TASK_STARTED", { title: "refine-resume", skill: "refine-resume", modelTier: "strong" }, 1)]);
    expect(view.tasks).toMatchObject([{ index: 1, skill: "refine-resume", status: "running" }]);
  });

  it("records the model tier a task runs on", () => {
    const view = fold([ev("RUN_STARTED", { skill: "extract-highlights" }),
      ev("TASK_STARTED", { title: "extract-highlights", skill: "extract-highlights", modelTier: "strong" }, 1)]);
    expect(view.tasks[0].modelTier).toBe("strong");
  });

  it("stores the final result", () => {
    expect(fold([ev("RUN_FINISHED", failedResult)])).toMatchObject({ phase: "done", result: { status: "failed" } });
  });

  it("ignores an event whose data has the wrong shape", () => {
    const before = fold([ev("PLAN_READY", { plan, fromCache: false })]);
    expect(reduceRunView(before, ev("TASK_STARTED", { title: 42 }, 1))).toBe(before);
  });

  it("ignores an event whose seq is not newer than the last one", () => {
    const before = fold([ev("PLAN_READY", { plan, fromCache: false }, undefined, 5)]);
    expect(reduceRunView(before, ev("TASK_STARTED", { title: "读取 JD", skill: "read-jd" }, 1, 5))).toBe(before);
  });

  // C1: seq restarts at 1 for every run.
  it("starts over for a second run whose seq restarts at 1", () => {
    const first = fold([ev("RUN_STARTED", { plan: "resume-generation" }), ev("PLAN_READY", { plan, fromCache: false }),
      ev("RUN_FINISHED", failedResult)]);
    const second = fold([ev("RUN_STARTED", { skill: "refine-resume" }, undefined, 1),
      ev("TASK_STARTED", { title: "refine-resume", skill: "refine-resume", modelTier: "strong" }, 1, 2)], first);
    expect(second).toMatchObject({ result: null, lastSeq: 2, tasks: [{ index: 1, skill: "refine-resume", status: "running" }] });
  });

  it("does not modify the view it is given", () => {
    const before = fold([ev("PLAN_READY", { plan, fromCache: false })]);
    const snapshot = structuredClone(before);
    reduceRunView(before, ev("TASK_STARTED", { title: "读取 JD", skill: "read-jd", modelTier: "fast" }, 1));
    expect(before).toEqual(snapshot);
  });
});

describe("createRunViewReducer", () => {
  const reduce = createRunViewReducer(z.object({ status: z.enum(["succeeded", "failed"]), reply: z.string() }));

  it("stores a final result of the shape it was given", () => {
    const view = [ev("RUN_FINISHED", { status: "succeeded", reply: "好" })].reduce(reduce, initialRunView);
    expect(view).toMatchObject({ phase: "done", result: { reply: "好" } });
  });

  it("ignores a final result of another shape", () => {
    const view = [ev("RUN_FINISHED", failedResult)].reduce(reduce, initialRunView);
    expect(view.result).toBeNull();
  });
});

describe("phaseLabel", () => {
  it("is empty before any run", () => {
    expect(phaseLabel(initialRunView, t)).toBe("");
  });

  it("names the planning and resolving stages", () => {
    expect(phaseLabel({ ...initialRunView, phase: "planning" }, t)).toBe("正在规划…");
    expect(phaseLabel({ ...initialRunView, phase: "resolving" }, t)).toBe("正在匹配 skill…");
  });

  it("tells a succeeded run from a failed one", () => {
    expect(phaseLabel({ ...initialRunView, phase: "done", result: succeededResult }, t)).toBe("已完成");
    expect(phaseLabel({ ...initialRunView, phase: "done", result: failedResult }, t)).toBe("运行失败");
  });
});
