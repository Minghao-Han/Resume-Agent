import { describe, it, expect, vi } from "vitest";
import type { RunResult, TaskResult, TaskStatus } from "@/lib/framework";
import { generationResultSchema } from "@/lib/generationEvents";
import type { TypstEngine } from "./typstCheck";
import { sanitizeGeneratedTypst } from "./typstOutput";
import {
  failureMessage, NO_JD_TEXT_ERROR, NOT_A_JD_ERROR, runGeneration, runRefine, summarizeTasks, URL_UNREADABLE_ERROR,
  type WorkflowDeps,
} from "./resumeWorkflow";

function taskResult(skill: string, output?: unknown, status: TaskStatus = "succeeded", error?: string): TaskResult {
  return {
    status, title: `任务 ${skill}`, skill, durationMs: 10, inputTokens: 3, outputTokens: 2, steps: 1,
    ...(output === undefined ? {} : { output }),
    ...(error === undefined ? {} : { error }),
  };
}

function runResult(entries: Array<[number, TaskResult]>, over: Partial<RunResult> = {}): RunResult {
  const output = entries.find(([, r]) => r.skill === "generate-resume" || r.skill === "refine-resume")?.[1].output;
  return {
    runId: "run-1", status: "succeeded", output, resultMap: new Map(entries),
    usage: { durationMs: 100, inputTokens: 30, outputTokens: 20 }, ...over,
  };
}

const page = (h: number) => `<g class="typst-page" data-page-height="${h}"></g>`;
const engine = (over: Partial<TypstEngine> = {}): TypstEngine => ({
  compileToSvg: async () => ({ svg: page(792), pageCount: 1 }),
  measureAutoHeight: async () => 720,
  countBodyChars: (s) => s.length,
  ...over,
});

function deps(run: RunResult): WorkflowDeps {
  return {
    runtime: { runPlan: async () => run, runSingleTask: async () => run },
    engine: engine(),
  };
}

const resume = { typstSource: "= Resume\n- Built APIs in Go", company: "Acme", role: "Backend Engineer", explanation: "选了两段后端经历。" };
const fullMap: Array<[number, TaskResult]> = [
  [0, taskResult("resolver", { bindings: {} })],
  [1, taskResult("analyze-jd", { company: "Acme", role: "Backend Engineer", keywords: ["Go"], requirements: [] })],
  [3, taskResult("generate-resume", resume)],
  [4, taskResult("review-resume", { issues: ["工作经历一节没有使用模板的 work 函数"] })],
];
/** The framework's error for a task that ran out of steps without an accepted submission. */
const REJECTED = "步数用尽且未提交合格的结果。";
const input = { jdText: "https://jobs.example.com/1", jdIsUrl: true, templateId: "t1" };

describe("runGeneration", () => {
  it("returns the resume with page info and the review issues", async () => {
    const result = await runGeneration(input, deps(runResult(fullMap)));
    expect(result).toMatchObject({ status: "succeeded", company: "Acme", role: "Backend Engineer", pageCount: 1, fillRatio: 0.91 });
    expect(result.explanation).toBe("选了两段后端经历。\n\n检查发现的问题:\n- 工作经历一节没有使用模板的 work 函数");
  });

  it("adds no keyword coverage note", async () => {
    const result = await runGeneration(input, deps(runResult(fullMap)));
    expect(result.explanation).not.toContain("关键词");
  });

  it("returns the submitted source unchanged when the automatic fixes change nothing", async () => {
    const result = await runGeneration(input, deps(runResult(fullMap)));
    expect(result).toMatchObject({ typstSource: resume.typstSource });
  });

  it("returns the fixed source when the automatic fixes change it", async () => {
    const map: Array<[number, TaskResult]> = [[4, taskResult("generate-resume", { ...resume, typstSource: "costs $800" })]];
    const result = await runGeneration(input, deps(runResult(map)));
    expect(result).toMatchObject({ typstSource: sanitizeGeneratedTypst("costs $800") });
  });

  it("returns a result that matches the shared result schema", async () => {
    const result = await runGeneration(input, deps(runResult(fullMap)));
    expect(generationResultSchema.safeParse(result).success).toBe(true);
  });

  it("notes the skipped review when the flow has no review task", async () => {
    const result = await runGeneration(input, deps(runResult([[1, taskResult("generate-resume", resume)]])));
    expect(result.status).toBe("succeeded");
    expect(result.explanation).toContain("已跳过检查结果");
  });

  it("treats a review task with a malformed output as not succeeded", async () => {
    const map: Array<[number, TaskResult]> = [[1, taskResult("generate-resume", resume)], [2, taskResult("review-resume", { issues: "x" })]];
    const result = await runGeneration(input, deps(runResult(map)));
    expect(result.explanation).toContain("已跳过检查结果");
  });

  it("returns a failed result with the task list when the run fails", async () => {
    const failed = { ...runResult([[5, taskResult("generate-resume", undefined, "failed")]]), status: "failed" as const, output: undefined, error: "任务 5 失败" };
    expect(await runGeneration(input, deps(failed))).toMatchObject({
      status: "failed", error: "任务 5 失败", pageCount: null, tasks: [{ index: 5, status: "failed" }],
    });
  });

  it("tells the user to paste the JD text when the analysis of a link was rejected", async () => {
    const map: Array<[number, TaskResult]> = [
      [1, taskResult("analyze-jd", undefined, "failed", REJECTED)],
      [3, taskResult("generate-resume", undefined, "skipped", "因任务 1 失败而跳过。")],
    ];
    const failed = runResult(map, { status: "failed", output: undefined, error: "因任务 1 失败而跳过。" });
    expect((await runGeneration(input, deps(failed))).error).toBe(URL_UNREADABLE_ERROR);
  });

  it("fails when the output task's result is not a resume", async () => {
    const odd = runResult([[1, taskResult("generate-resume", { text: "oops" })]]);
    expect(await runGeneration(input, deps(odd))).toMatchObject({ status: "failed", error: expect.stringContaining("格式") });
  });

  // Review Focus 4
  it("still returns the resume when the final source does not compile", async () => {
    const broken = { ...deps(runResult(fullMap)), engine: engine({ compileToSvg: async () => { throw new Error("unclosed delimiter"); } }) };
    const result = await runGeneration(input, broken);
    expect(result).toMatchObject({ status: "succeeded", pageCount: null, fillRatio: null });
    expect(result.explanation).toContain("unclosed delimiter");
  });

  it("reports a page count above one as a fact without failing", async () => {
    const long = { ...deps(runResult(fullMap)), engine: engine({ compileToSvg: async () => ({ svg: page(792), pageCount: 2 }) }) };
    expect(await runGeneration(input, long)).toMatchObject({ status: "succeeded", pageCount: 2 });
  });
});

describe("summarizeTasks", () => {
  it("summarizes tasks as a plain array without their outputs", () => {
    const tasks = summarizeTasks(new Map(fullMap));
    expect(tasks.map((t) => t.index)).toEqual([0, 1, 3, 4]);
    expect(JSON.stringify(tasks)).not.toContain("Built APIs in Go");
  });

  it("orders tasks by index even when the map is not", () => {
    const tasks = summarizeTasks(new Map([[5, taskResult("review-resume")], [1, taskResult("analyze-jd")]]));
    expect(tasks.map((t) => t.index)).toEqual([1, 5]);
  });
});

describe("failureMessage", () => {
  const analysisFailed = (error?: string) => new Map([[1, taskResult("analyze-jd", undefined, "failed", error)]]);
  const link = { jdText: "https://jobs.example.com/1", jdIsUrl: true };

  it("tells the user to paste the text when the analysis of a link was rejected", () => {
    expect(failureMessage("因任务 1 失败而跳过。", analysisFailed(REJECTED), link)).toBe(URL_UNREADABLE_ERROR);
  });

  it("tells the user the JD text is missing when the pasted text was empty", () => {
    expect(failureMessage("x", analysisFailed(REJECTED), { jdText: "  ", jdIsUrl: false })).toBe(NO_JD_TEXT_ERROR);
  });

  it("tells the user the pasted text is not a JD when its analysis was rejected", () => {
    expect(failureMessage("x", analysisFailed(REJECTED), { jdText: "请登录后继续", jdIsUrl: false })).toBe(NOT_A_JD_ERROR);
  });

  it("keeps the model error of a failed analysis instead of a JD message", () => {
    expect(failureMessage("因任务 1 失败而跳过。", analysisFailed("模型调用失败:connect ECONNREFUSED"), link))
      .toBe("模型调用失败:connect ECONNREFUSED");
  });

  it("keeps the run error when the analysis did not fail", () => {
    const map = new Map([[1, taskResult("analyze-jd", { role: "x" })], [3, taskResult("generate-resume", undefined, "failed", "x")]]);
    expect(failureMessage("任务失败", map, link)).toBe("任务失败");
  });
});

describe("runRefine", () => {
  it("runs a refinement as a single task with the chat history and no flow checks", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(runResult([[1, taskResult("refine-resume", resume)]]));
    const history = [{ role: "user" as const, content: "JD" }, { role: "assistant" as const, content: "说明" }];
    const refine = { ...input, currentTypstSource: "= Old", message: "更短一些" };
    const result = await runRefine(refine, history, { ...deps(runResult([])), runtime: { runPlan: vi.fn(), runSingleTask } });
    expect(runSingleTask).toHaveBeenCalledWith("refine-resume", refine, history);
    expect(result.explanation).toBe("选了两段后端经历。");
  });
});
