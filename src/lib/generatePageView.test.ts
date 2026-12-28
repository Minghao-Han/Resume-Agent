import { describe, it, expect } from "vitest";
import { errorInfo } from "./errors";
import { GenerateError } from "./generateClient";
import type { GenerationResult } from "./generationEvents";
import {
  GENERATE_STAND_IN, generateErrorOutcome, isGenerateMessage, isTaskExpanded, modelTierLabel, resultMessage, runInProgress, taskProgress, taskStatusLabel,
  taskUsageText, usageLine,
} from "./generatePageView";
import { createTranslator } from "./i18n/translate";
import { initialRunView, type TaskView } from "./runView";

const t = createTranslator("zh");
const en = createTranslator("en");

const succeeded: GenerationResult = {
  status: "succeeded", typstSource: "= CV", explanation: "选了两段后端经历", pageCount: 1, fillRatio: 0.934,
  usage: { durationMs: 84_200, inputTokens: 41_230, outputTokens: 6_870 }, tasks: [],
};
const failed: GenerationResult = {
  status: "failed", error: { code: "PLANNING_FAILED", params: { detail: "连接被拒绝" } }, pageCount: null, fillRatio: null,
  usage: { durationMs: 10, inputTokens: 0, outputTokens: 0 }, tasks: [],
};

const task = (fields: Partial<TaskView> = {}): TaskView => ({
  index: 1, title: "读取 JD", skill: "read-jd", generated: false, status: "pending", entries: [], ...fields,
});

describe("usageLine", () => {
  it("shows time, tokens, pages and fill", () => {
    expect(usageLine(succeeded, t)).toBe("本次耗时 84.2 秒 · tokens 输入 41,230 / 输出 6,870 · 1 页 · 填充约 93%");
  });

  it("leaves out pages and fill when they are unknown", () => {
    expect(usageLine({ ...succeeded, pageCount: null, fillRatio: null }, t)).toBe("本次耗时 84.2 秒 · tokens 输入 41,230 / 输出 6,870");
  });
});

describe("resultMessage", () => {
  it("uses the explanation of a successful run", () => {
    expect(resultMessage(succeeded, t)).toBe("选了两段后端经历");
  });

  it("words the server's notes after the explanation", () => {
    const notes: GenerationResult["notes"] = [
      { key: "compileFailed", items: ["unclosed delimiter", "unknown variable"] },
      { key: "reviewIssues", items: ["第一条太长", "缺少数字"] },
    ];
    expect(resultMessage({ ...succeeded, notes }, t)).toBe(
      "选了两段后端经历\n\n最终源码未能编译：unclosed delimiter；unknown variable\n\n检查发现的问题：\n- 第一条太长\n- 缺少数字");
    expect(resultMessage({ ...succeeded, explanation: "", notes: [{ key: "reviewSkipped" }] }, en))
      .toBe("Review skipped: no review-resume task succeeded in this run.");
  });

  it("says the resume is ready when there is neither an explanation nor a note", () => {
    expect(resultMessage({ ...succeeded, explanation: undefined, notes: [] }, t)).toBe("已生成简历。");
  });

  it("states the reason of a failed run", () => {
    expect(resultMessage(failed, t)).toBe("⚠️ 运行失败：规划失败：连接被拒绝");
    expect(resultMessage({ ...failed, error: undefined }, t)).toBe("⚠️ 运行失败：未知原因");
  });
});

describe("generateErrorOutcome", () => {
  it("reports missing configuration items", () => {
    expect(generateErrorOutcome(new GenerateError(errorInfo("LLM_CONFIG_INCOMPLETE"), 400, ["LLM_API_KEY"]), false)).toEqual({ missing: ["LLM_API_KEY"] });
  });

  it("treats a stream that broke off after the run started as a lost connection", () => {
    expect(generateErrorOutcome(new GenerateError(errorInfo("STREAM_CONNECTION_LOST"), 0), true)).toEqual({ error: { code: "STREAM_CONNECTION_LOST" }, connectionLost: true });
  });

  it("does not mark a failure before the run started as a lost connection", () => {
    expect(generateErrorOutcome(new GenerateError(errorInfo("NETWORK_ERROR"), 0), false)).toEqual({ error: { code: "NETWORK_ERROR" }, connectionLost: false });
  });

  it("passes on the server's reason of an error response", () => {
    expect(generateErrorOutcome(new GenerateError(errorInfo("GENERATE_TEMPLATE_NOT_FOUND"), 404), false)).toEqual({ error: { code: "GENERATE_TEMPLATE_NOT_FOUND" }, connectionLost: false });
  });

  it("gives a generic reason for an unexpected error", () => {
    expect(generateErrorOutcome(new Error("boom"), true)).toEqual({ error: { code: "UNEXPECTED_ERROR" }, connectionLost: false });
  });
});

describe("taskStatusLabel", () => {
  it("names every status", () => {
    expect((["pending", "running", "succeeded", "failed", "skipped"] as const).map((status) => taskStatusLabel(status, t)))
      .toEqual(["等待", "进行中", "完成", "失败", "已跳过"]);
  });
});

describe("taskUsageText", () => {
  it("shows time and tokens of a finished task", () => {
    expect(taskUsageText(task({ status: "succeeded", durationMs: 3_210, inputTokens: 1_234, outputTokens: 567 }), t))
      .toBe("3.2 秒 · 输入 1,234 / 输出 567");
  });

  it("shows nothing for a task that has not finished", () => {
    expect(taskUsageText(task({ status: "running" }), t)).toBeNull();
  });

  it("shows nothing for a skipped task", () => {
    expect(taskUsageText(task({ status: "skipped", durationMs: 0, inputTokens: 0, outputTokens: 0 }), t)).toBeNull();
  });
});

describe("isTaskExpanded", () => {
  it("expands a running task the user has not touched", () => {
    expect(isTaskExpanded(task({ status: "running" }), {})).toBe(true);
  });

  it("collapses a finished task the user has not touched", () => {
    expect(isTaskExpanded(task({ status: "succeeded" }), {})).toBe(false);
  });

  it("keeps the user's choice", () => {
    expect(isTaskExpanded(task({ status: "running" }), { 1: false })).toBe(false);
  });
});

describe("runInProgress", () => {
  it("is false before any run and after the run finished", () => {
    expect([runInProgress(initialRunView), runInProgress({ ...initialRunView, phase: "done" })]).toEqual([false, false]);
  });

  it("is true while planning or running", () => {
    expect([runInProgress({ ...initialRunView, phase: "planning" }), runInProgress({ ...initialRunView, phase: "running" })])
      .toEqual([true, true]);
  });
});

describe("modelTierLabel", () => {
  it("names each tier the way the settings page does", () => {
    expect([modelTierLabel("fast", t), modelTierLabel("standard", t), modelTierLabel("strong", t)]).toEqual(["快速模型", "标准模型", "强模型"]);
  });
});

describe("taskProgress", () => {
  it("is unknown before the task list arrives", () => {
    expect(taskProgress({ ...initialRunView, phase: "planning" })).toBeNull();
  });

  it("counts every task that ended, whatever its outcome", () => {
    const tasks = [
      task({ index: 1, status: "succeeded" }), task({ index: 2, status: "failed" }), task({ index: 3, status: "skipped" }),
      task({ index: 4, status: "running" }), task({ index: 5 }),
    ];
    expect(taskProgress({ ...initialRunView, phase: "running", tasks })).toEqual({ finished: 3, total: 5 });
  });
});

describe("isGenerateMessage", () => {
  it("recognises only the stand-in a Generate turn adds, so the chat can hide it", () => {
    expect(isGenerateMessage({ role: "user", content: GENERATE_STAND_IN })).toBe(true);
    expect(isGenerateMessage({ role: "assistant", content: GENERATE_STAND_IN })).toBe(false);
    expect(isGenerateMessage({ role: "user", content: "更短一些" })).toBe(false);
  });

  it("keeps the job description out of the conversation", () => {
    expect(GENERATE_STAND_IN).not.toMatch(/JD:|http/);
  });
});
