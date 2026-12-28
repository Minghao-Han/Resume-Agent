import { z } from "zod";
import type { AgentRuntime, ChatMessage, ResultMap, RunResult, TaskResult } from "@/lib/framework";
import { errorDetail, errorInfo, type ErrorCode, type ErrorInfo } from "@/lib/errors";
import type { GenerationNote, GenerationResult, TaskSummary } from "@/lib/generationEvents";
import type { InterfaceLanguage } from "./interfaceLanguage";
import { checkDocument, compiledSource, type TypstEngine } from "./typstCheck";

export const PLAN_NAME = "resume-generation";
/** The only skill the app runs through the single-task entry point (fixed here, never taken from a request). */
export const REFINE_SKILL = "refine-resume";
const ANALYZE_JD_SKILL = "analyze-jd";
/**
 * The framework's error code for a task that used up its steps without an accepted submission (react.ts).
 * analyze-jd fails this way on purpose when the JD is missing, unreadable or not a JD; every other task
 * error (model call, timeout, crash) is shown as it is.
 */
const REJECTED_SUBMISSION_CODE: ErrorCode = "TASK_STEPS_EXHAUSTED";
const REVIEW_SKILL = "review-resume";


/**
 * The run input every task of the run reads. `language` is the interface language: what the skills write
 * their user-visible text in (never the resume, whose language follows the saved data and the JD).
 */
export type GenerationInput = { jdText: string; jdIsUrl: boolean; templateId: string; language: InterfaceLanguage };
export type RefineInput = GenerationInput & { currentTypstSource: string; message: string };
export type WorkflowDeps = {
  runtime: Pick<AgentRuntime, "runPlan" | "runSingleTask">;
  engine: TypstEngine;
};

const resumeOutputSchema = z.object({
  typstSource: z.string().min(1),
  company: z.string().default(""),
  role: z.string().default(""),
  explanation: z.string().default(""),
});
const reviewOutputSchema = z.object({ issues: z.array(z.string()) });

function sortedEntries(resultMap: ResultMap): Array<[number, TaskResult]> {
  return [...resultMap.entries()].sort(([a], [b]) => a - b);
}

/** Plain array in index order, without task outputs. */
export function summarizeTasks(resultMap: ResultMap): TaskSummary[] {
  return sortedEntries(resultMap).map(([index, r]) => ({
    index, title: r.title, skill: r.skill, status: r.status,
    ...(r.error === undefined ? {} : { error: r.error }),
    durationMs: r.durationMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, steps: r.steps,
  }));
}

/** The validated output of the lowest-index succeeded task bound to `skill`, or null. */
function taskOutput<T>(resultMap: ResultMap, skill: string, schema: z.ZodType<T>): T | null {
  const found = sortedEntries(resultMap).find(([, r]) => r.skill === skill);
  if (!found || found[1].status !== "succeeded") return null;
  const parsed = schema.safeParse(found[1].output);
  return parsed.success ? parsed.data : null;
}

/**
 * The error of a failed run. When analyze-jd was rejected (it fails on purpose when the JD is missing,
 * unreadable or not a JD), the user gets a fixed code for the kind of input; any other analyze-jd error
 * (e.g. the model call failed) is shown as it is.
 */
export function failureError(
  runError: ErrorInfo | undefined, resultMap: ResultMap, input: Pick<GenerationInput, "jdText" | "jdIsUrl">,
): ErrorInfo {
  const analysis = sortedEntries(resultMap).find(([, r]) => r.skill === ANALYZE_JD_SKILL && r.status === "failed")?.[1];
  if (!analysis) return runError ?? errorInfo("RUN_FAILED");
  if (analysis.error?.code !== REJECTED_SUBMISSION_CODE) return analysis.error ?? runError ?? errorInfo("RUN_FAILED");
  if (input.jdIsUrl) return errorInfo("JD_URL_UNREADABLE");
  return errorInfo(input.jdText.trim() === "" ? "JD_TEXT_MISSING" : "JD_NOT_RECOGNIZED");
}

function reviewNotes(run: RunResult): GenerationNote[] {
  try {
    const review = taskOutput(run.resultMap, REVIEW_SKILL, reviewOutputSchema);
    if (!review) return [{ key: "reviewSkipped" }];
    return review.issues.length > 0 ? [{ key: "reviewIssues", items: review.issues }] : [];
  } catch (err) {
    return [{ key: "reviewFailed", items: [errorDetail(err)] }];
  }
}

async function finalize(
  run: RunResult, deps: WorkflowDeps, options: { flowChecks: boolean; input: GenerationInput },
): Promise<GenerationResult> {
  const tasks = summarizeTasks(run.resultMap);
  const usage = run.usage;
  const failed = (error: ErrorInfo): GenerationResult => ({ status: "failed", error, pageCount: null, fillRatio: null, usage, tasks });
  if (run.status === "failed") return failed(failureError(run.error, run.resultMap, options.input));

  const parsed = resumeOutputSchema.safeParse(run.output);
  if (!parsed.success) return failed(errorInfo("RESUME_OUTPUT_INVALID"));
  const resume = parsed.data;

  let typstSource = resume.typstSource;
  let pageCount: number | null = null;
  let fillRatio: number | null = null;
  const notes: GenerationNote[] = [];
  try {
    const check = await checkDocument(resume.typstSource, deps.engine);
    typstSource = compiledSource(resume.typstSource, check);
    pageCount = check.pageCount;
    fillRatio = check.fillRatio;
    if (!check.ok) notes.push({ key: "compileFailed", items: check.errors });
  } catch (err) {
    notes.push({ key: "compileCheckFailed", items: [errorDetail(err)] });
  }
  if (options.flowChecks) notes.push(...reviewNotes(run));

  return {
    status: "succeeded", typstSource, company: resume.company, role: resume.role, explanation: resume.explanation, notes,
    pageCount, fillRatio, usage, tasks,
  };
}

/**
 * Runs the built-in resume-generation plan and post-processes its result. Never rejects.
 * The planner writes the task titles the user sees, so it is given the language too; a plan cached for
 * one language is not reused for another.
 */
export async function runGeneration(input: GenerationInput, deps: WorkflowDeps): Promise<GenerationResult> {
  const run = await deps.runtime.runPlan(PLAN_NAME, input, { planningInput: { language: input.language } });
  return finalize(run, deps, { flowChecks: true, input });
}

/** Runs the fixed refine-resume skill as a single task with the chat history. Never rejects. */
export async function runRefine(
  input: RefineInput, history: ChatMessage[], deps: WorkflowDeps,
): Promise<GenerationResult> {
  const run = await deps.runtime.runSingleTask(REFINE_SKILL, input, history);
  return finalize(run, deps, { flowChecks: false, input });
}
