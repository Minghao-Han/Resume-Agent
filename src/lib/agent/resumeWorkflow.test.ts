import { describe, it, expect, vi } from "vitest";
import type { RunResult, TaskResult, TaskStatus } from "@/lib/framework";
import { generationResultSchema } from "@/lib/generationEvents";
import type { TypstEngine } from "./typstCheck";
import { sanitizeGeneratedTypst } from "./typstOutput";
import type { ExperienceBrief } from "./tools/resumeData";
import {
  failureMessage, NO_JD_TEXT_ERROR, runGeneration, runRefine, summarizeTasks, URL_UNREADABLE_ERROR, type WorkflowDeps,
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

const experiences: ExperienceBrief[] = [{
  id: "e1", title: "后端实习", org: "Acme", type: "work", startDate: "2025-01", endDate: "2025-06",
  highlights: [{ id: "h1", title: "消息队列迁移", summary: "", tags: ["Kafka"], skills: [] }],
}];

function deps(run: RunResult): WorkflowDeps {
  return {
    runtime: { runPlan: async () => run, runSingleTask: async () => run },
    engine: engine(),
    data: { listExperiences: async () => experiences },
  };
}

const resume = { typstSource: "= Resume\n- Built APIs in Go", company: "Acme", role: "Backend Engineer", explanation: "选了两段后端经历。" };
const fullMap: Array<[number, TaskResult]> = [
  [0, taskResult("resolver", { bindings: {} })],
  [1, taskResult("read-jd", { jdText: "We use Go and Kafka." })],
  [4, taskResult("generate-resume", resume)],
  [5, taskResult("review-resume", { issues: ["工作经历一节没有使用模板的 work 函数"] })],
];
const input = { jdText: "https://jobs.example.com/1", jdIsUrl: true, templateId: "t1" };

describe("runGeneration", () => {
  it("returns the resume with page info, review issues and the keyword note", async () => {
    const result = await runGeneration(input, deps(runResult(fullMap)));
    expect(result).toMatchObject({ status: "succeeded", company: "Acme", role: "Backend Engineer", pageCount: 1, fillRatio: 0.91 });
    expect(result.explanation).toContain("选了两段后端经历。");
    expect(result.explanation).toContain("工作经历一节没有使用模板的 work 函数");
    expect(result.explanation).toContain("Kafka");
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

  it("notes skipped checks when the flow has no review or read-jd task", async () => {
    const result = await runGeneration(input, deps(runResult([[1, taskResult("generate-resume", resume)]])));
    expect(result.status).toBe("succeeded");
    expect(result.explanation).toMatch(/已跳过.*关键词/);
    expect(result.explanation).toMatch(/已跳过.*检查/);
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

  it("tells the user to paste the JD text when reading the link failed generically", async () => {
    const map: Array<[number, TaskResult]> = [
      [1, taskResult("read-jd", undefined, "failed", "步数用尽且未提交合格的结果。")],
      [5, taskResult("generate-resume", undefined, "skipped", "因任务 1 失败而跳过。")],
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

  it("still returns the resume and names the step when a post-processing step throws", async () => {
    const failing = { ...deps(runResult(fullMap)), data: { listExperiences: async () => { throw new Error("db closed"); } } };
    const result = await runGeneration(input, failing);
    expect(result).toMatchObject({ status: "succeeded", typstSource: resume.typstSource });
    expect(result.explanation).toMatch(/关键词覆盖检查出错.*db closed/);
  });
});

describe("summarizeTasks", () => {
  it("summarizes tasks as a plain array without their outputs", () => {
    const tasks = summarizeTasks(new Map(fullMap));
    expect(tasks.map((t) => t.index)).toEqual([0, 1, 4, 5]);
    expect(JSON.stringify(tasks)).not.toContain("Built APIs in Go");
  });

  it("orders tasks by index even when the map is not", () => {
    const tasks = summarizeTasks(new Map([[5, taskResult("review-resume")], [1, taskResult("read-jd")]]));
    expect(tasks.map((t) => t.index)).toEqual([1, 5]);
  });
});

describe("failureMessage", () => {
  const readJdFailed = (error?: string) => new Map([[1, taskResult("read-jd", undefined, "failed", error)]]);

  it("replaces a read-jd failure on a link with the paste-the-text message", () => {
    expect(failureMessage("任务失败", readJdFailed("任务超时。"), true)).toBe(URL_UNREADABLE_ERROR);
  });

  it("maps a read-jd failure on a link to the paste-the-text message whatever the framework said", () => {
    expect(failureMessage("任务失败", readJdFailed("提交的结果不符合 schema:jdText 不能为空"), true)).toBe(URL_UNREADABLE_ERROR);
  });

  it("tells the user the JD text is missing when read-jd failed on pasted text", () => {
    expect(failureMessage("任务失败", readJdFailed("提交的结果不符合 schema"), false)).toBe(NO_JD_TEXT_ERROR);
  });

  it("keeps the run error when read-jd did not fail", () => {
    const map = new Map([[1, taskResult("read-jd", { jdText: "Go" })], [5, taskResult("generate-resume", undefined, "failed", "x")]]);
    expect(failureMessage("任务失败", map, true)).toBe("任务失败");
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
