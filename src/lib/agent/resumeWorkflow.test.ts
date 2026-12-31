import { describe, it, expect, vi } from "vitest";
import { errorInfo, type ErrorInfo } from "@/lib/errors";
import type { RunResult, TaskResult, TaskStatus } from "@/lib/framework";
import { generationResultSchema } from "@/lib/generationEvents";
import type { TypstEngine } from "./typstCheck";
import { sanitizeGeneratedTypst } from "./typstOutput";
import {
  failureError, runGeneration, runRefine, summarizeTasks, type GenerationInput, type WorkflowDeps,
} from "./resumeWorkflow";

function taskResult(skill: string, output?: unknown, status: TaskStatus = "succeeded", error?: ErrorInfo): TaskResult {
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

const profile = { name: "", phone: "", email: "", location: "", github: "", linkedin: "", educations: [], skills: [] };
const data: WorkflowDeps["data"] = {
  listExperiences: async () => [],
  getProfile: async () => profile,
  getTemplateSource: async () => "= Template",
  getHighlights: async () => [],
};

function deps(run: RunResult): WorkflowDeps {
  return {
    data,
    fetchJd: async (url) => ({ url, text: "Backend Engineer", truncated: false }),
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
const REJECTED = errorInfo("TASK_STEPS_EXHAUSTED");
const SKIPPED = errorInfo("TASK_SKIPPED", { index: 1 });
const MODEL_FAILED = errorInfo("MODEL_CALL_FAILED", { detail: "connect ECONNREFUSED" });
const input: GenerationInput = { jdText: "https://jobs.example.com/1", jdIsUrl: true, templateId: "t1", language: "Chinese" };

describe("runGeneration", () => {
  it("prepares the URL and saved data before the run and reads selected highlights for generation", async () => {
    const fetchJd = vi.fn().mockResolvedValue({ text: "Prepared JD" });
    const listExperiences = vi.fn().mockResolvedValue([{ id: "experience-1" }]);
    const getProfile = vi.fn().mockResolvedValue(profile);
    const getHighlights = vi.fn().mockResolvedValue([{ id: "selected" }]);
    const runPlan: WorkflowDeps["runtime"]["runPlan"] = async (_name, _input, options) => {
      expect(fetchJd).toHaveBeenCalledWith(input.jdText);
      expect(listExperiences).toHaveBeenCalledOnce();
      expect(getProfile).toHaveBeenCalledOnce();
      const prepare = options!.prepareTaskInput!;
      expect(await prepare("analyze-jd", [])).toMatchObject({ jdText: "Prepared JD" });
      expect(await prepare("select-highlights", [])).toMatchObject({ experiences: [{ id: "experience-1" }] });
      expect(await prepare("generate-resume", [{
        index: 2, title: "Selection", output: { selections: [{ highlightId: "selected" }, { highlightId: "missing" }] },
      }])).toMatchObject({
        profile, templateSource: "= Template", highlights: [{ id: "selected" }], missingHighlightIds: ["missing"],
      });
      expect(await prepare("review-resume", [])).toMatchObject({ templateSource: "= Template" });
      expect(await prepare("custom-step", [])).toEqual(input);
      return runResult(fullMap);
    };
    const setup = deps(runResult(fullMap));
    const result = await runGeneration(input, {
      ...setup, fetchJd, data: { ...data, listExperiences, getProfile, getHighlights },
      runtime: { ...setup.runtime, runPlan },
    });
    expect(result.status).toBe("succeeded");
    expect(getHighlights).toHaveBeenCalledWith(["selected", "missing"], ["title", "resumeBullet", "tags", "skills"]);
  });

  it("returns an unreadable URL without calling the model", async () => {
    const runPlan = vi.fn();
    const result = await runGeneration(input, {
      ...deps(runResult([])), fetchJd: async () => ({ error: "HTTP 404" }), runtime: { runPlan, runSingleTask: vi.fn() },
    });
    expect(result).toMatchObject({ status: "failed", error: { code: "JD_URL_UNREADABLE" }, usage: { inputTokens: 0, outputTokens: 0 } });
    expect(runPlan).not.toHaveBeenCalled();
  });

  it.each(["Chinese", "English"] as const)("gives the %s interface language to every task and to the planner", async (language) => {
    const runPlan = vi.fn().mockResolvedValue(runResult(fullMap));
    await runGeneration({ ...input, language }, { ...deps(runResult([])), runtime: { runPlan, runSingleTask: vi.fn() } });
    expect(runPlan).toHaveBeenCalledWith("resume-generation", { ...input, language }, { planningInput: { language }, prepareTaskInput: expect.any(Function) });
  });

  it("returns the resume with page info and the review issues", async () => {
    const result = await runGeneration(input, deps(runResult(fullMap)));
    expect(result).toMatchObject({ status: "succeeded", company: "Acme", role: "Backend Engineer", pageCount: 1, fillRatio: 0.91 });
    expect(result.explanation).toBe("选了两段后端经历。");
    expect(result.notes).toEqual([{ key: "reviewIssues", items: ["工作经历一节没有使用模板的 work 函数"] }]);
  });

  it("adds no note when the review found nothing", async () => {
    const clean = fullMap.map(([index, r]): [number, TaskResult] => [index, r.skill === "review-resume" ? taskResult("review-resume", { issues: [] }) : r]);
    expect((await runGeneration(input, deps(runResult(clean)))).notes).toEqual([]);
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
    expect(result.notes).toEqual([{ key: "reviewSkipped" }]);
  });

  it("treats a review task with a malformed output as not succeeded", async () => {
    const map: Array<[number, TaskResult]> = [[1, taskResult("generate-resume", resume)], [2, taskResult("review-resume", { issues: "x" })]];
    const result = await runGeneration(input, deps(runResult(map)));
    expect(result.notes).toEqual([{ key: "reviewSkipped" }]);
  });

  it("returns a failed result with the task list when the run fails", async () => {
    const failed = { ...runResult([[5, taskResult("generate-resume", undefined, "failed")]]), status: "failed" as const, output: undefined, error: errorInfo("TASK_FAILED") };
    expect(await runGeneration(input, deps(failed))).toMatchObject({
      status: "failed", error: { code: "TASK_FAILED" }, pageCount: null, tasks: [{ index: 5, status: "failed" }],
    });
  });

  it("tells the user to paste the JD text when the analysis of a link was rejected", async () => {
    const map: Array<[number, TaskResult]> = [
      [1, taskResult("analyze-jd", undefined, "failed", REJECTED)],
      [3, taskResult("generate-resume", undefined, "skipped", SKIPPED)],
    ];
    const failed = runResult(map, { status: "failed", output: undefined, error: SKIPPED });
    expect((await runGeneration(input, deps(failed))).error).toEqual({ code: "JD_URL_UNREADABLE" });
  });

  it("fails when the output task's result is not a resume", async () => {
    const odd = runResult([[1, taskResult("generate-resume", { text: "oops" })]]);
    expect(await runGeneration(input, deps(odd))).toMatchObject({ status: "failed", error: { code: "RESUME_OUTPUT_INVALID" } });
  });

  // Review Focus 4
  it("still returns the resume when the final source does not compile", async () => {
    const broken = { ...deps(runResult(fullMap)), engine: engine({ compileToSvg: async () => { throw new Error("unclosed delimiter"); } }) };
    const result = await runGeneration(input, broken);
    expect(result).toMatchObject({ status: "succeeded", pageCount: null, fillRatio: null });
    expect(result.explanation).toBe("选了两段后端经历。");
    expect(result.notes?.[0]).toEqual({ key: "compileFailed", items: [expect.stringContaining("unclosed delimiter")] });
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

describe("failureError", () => {
  const analysisFailed = (error?: ErrorInfo) => new Map([[1, taskResult("analyze-jd", undefined, "failed", error)]]);
  const link = { jdText: "https://jobs.example.com/1", jdIsUrl: true };

  it("tells the user to paste the text when the analysis of a link was rejected", () => {
    expect(failureError(SKIPPED, analysisFailed(REJECTED), link)).toEqual({ code: "JD_URL_UNREADABLE" });
  });

  it("tells the user the JD text is missing when the pasted text was empty", () => {
    expect(failureError(SKIPPED, analysisFailed(REJECTED), { jdText: "  ", jdIsUrl: false })).toEqual({ code: "JD_TEXT_MISSING" });
  });

  it("tells the user the pasted text is not a JD when its analysis was rejected", () => {
    expect(failureError(SKIPPED, analysisFailed(REJECTED), { jdText: "请登录后继续", jdIsUrl: false })).toEqual({ code: "JD_NOT_RECOGNIZED" });
  });

  it("keeps the model error of a failed analysis instead of a JD message", () => {
    expect(failureError(SKIPPED, analysisFailed(MODEL_FAILED), link)).toEqual(MODEL_FAILED);
  });

  it("keeps the run error when the analysis did not fail", () => {
    const map = new Map([[1, taskResult("analyze-jd", { role: "x" })], [3, taskResult("generate-resume", undefined, "failed", MODEL_FAILED)]]);
    expect(failureError(errorInfo("TASK_FAILED"), map, link)).toEqual({ code: "TASK_FAILED" });
  });

  it("falls back to RUN_FAILED when the run gave no error", () => {
    expect(failureError(undefined, new Map(), link)).toEqual({ code: "RUN_FAILED" });
  });
});

describe("runRefine", () => {
  it("runs a refinement as a single task with the chat history and no flow checks", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(runResult([[1, taskResult("refine-resume", resume)]]));
    const history = [{ role: "user" as const, content: "JD" }, { role: "assistant" as const, content: "说明" }];
    const refine = { ...input, currentTypstSource: "= Old", message: "更短一些" };
    const result = await runRefine(refine, history, { ...deps(runResult([])), runtime: { runPlan: vi.fn(), runSingleTask } });
    expect(runSingleTask).toHaveBeenCalledWith("refine-resume", { ...refine, profile }, history);
    expect(result.explanation).toBe("选了两段后端经历。");
    expect(result.notes).toEqual([]);
  });
});
