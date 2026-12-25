import { z } from "zod";
import type { AgentRuntime, ChatMessage, ResultMap, RunResult, TaskResult } from "@/lib/framework";
import type { GenerationResult, TaskSummary } from "@/lib/generationEvents";
import { checkDocument, compiledSource, type TypstEngine } from "./typstCheck";

export const PLAN_NAME = "resume-generation";
/** The only skill the app runs through the single-task entry point (fixed here, never taken from a request). */
export const REFINE_SKILL = "refine-resume";
const ANALYZE_JD_SKILL = "analyze-jd";
/**
 * The framework's error for a task that used up its steps without an accepted submission (react.ts,
 * not exported). analyze-jd fails this way on purpose when the JD is missing, unreadable or not a JD;
 * every other task error (model call, timeout, crash) is shown as it is.
 */
const REJECTED_SUBMISSION_ERROR = "步数用尽且未提交合格的结果。";
const REVIEW_SKILL = "review-resume";

export const URL_UNREADABLE_ERROR = "无法读取该链接的内容,请改为直接粘贴 JD 文本。";
export const NO_JD_TEXT_ERROR = "没有提供 JD 正文,请粘贴 JD 文本或链接。";
export const NOT_A_JD_ERROR = "无法从这段文字里识别出职位描述,请确认粘贴的是完整的 JD。";
const BAD_OUTPUT_ERROR = "生成结果的格式不正确,无法取出简历源码。";
const REVIEW_SKIPPED_NOTE = "已跳过检查结果(流程里没有成功的 review-resume 任务)。";

export type GenerationInput = { jdText: string; jdIsUrl: boolean; templateId: string };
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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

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
 * The error shown for a failed run. When analyze-jd was rejected (it fails on purpose when the JD is
 * missing, unreadable or not a JD), the user gets a fixed message for the kind of input; any other
 * analyze-jd error (e.g. the model call failed) is shown as it is.
 */
export function failureMessage(
  runError: string | undefined, resultMap: ResultMap, input: Pick<GenerationInput, "jdText" | "jdIsUrl">,
): string {
  const analysis = sortedEntries(resultMap).find(([, r]) => r.skill === ANALYZE_JD_SKILL && r.status === "failed")?.[1];
  if (!analysis) return runError ?? "运行失败。";
  if (analysis.error !== REJECTED_SUBMISSION_ERROR) return analysis.error ?? runError ?? "运行失败。";
  if (input.jdIsUrl) return URL_UNREADABLE_ERROR;
  return input.jdText.trim() === "" ? NO_JD_TEXT_ERROR : NOT_A_JD_ERROR;
}

function reviewNotes(run: RunResult): string[] {
  try {
    const review = taskOutput(run.resultMap, REVIEW_SKILL, reviewOutputSchema);
    if (!review) return [REVIEW_SKIPPED_NOTE];
    return review.issues.length > 0 ? [`检查发现的问题:\n${review.issues.map((i) => `- ${i}`).join("\n")}`] : [];
  } catch (err) {
    return [`整理检查结果出错:${errorMessage(err)}`];
  }
}

async function finalize(
  run: RunResult, deps: WorkflowDeps, options: { flowChecks: boolean; input: GenerationInput },
): Promise<GenerationResult> {
  const tasks = summarizeTasks(run.resultMap);
  const usage = run.usage;
  const failed = (error: string): GenerationResult => ({ status: "failed", error, pageCount: null, fillRatio: null, usage, tasks });
  if (run.status === "failed") return failed(failureMessage(run.error, run.resultMap, options.input));

  const parsed = resumeOutputSchema.safeParse(run.output);
  if (!parsed.success) return failed(BAD_OUTPUT_ERROR);
  const resume = parsed.data;

  let typstSource = resume.typstSource;
  let pageCount: number | null = null;
  let fillRatio: number | null = null;
  const notes: string[] = [];
  try {
    const check = await checkDocument(resume.typstSource, deps.engine);
    typstSource = compiledSource(resume.typstSource, check);
    pageCount = check.pageCount;
    fillRatio = check.fillRatio;
    if (!check.ok) notes.push(`最终源码未能编译:${check.errors.join(";")}`);
  } catch (err) {
    notes.push(`编译检查出错:${errorMessage(err)}`);
  }
  if (options.flowChecks) notes.push(...reviewNotes(run));

  const explanation = [resume.explanation, ...notes].filter((part) => part.length > 0).join("\n\n");
  return {
    status: "succeeded", typstSource, company: resume.company, role: resume.role, explanation,
    pageCount, fillRatio, usage, tasks,
  };
}

/** Runs the built-in resume-generation plan and post-processes its result. Never rejects. */
export async function runGeneration(input: GenerationInput, deps: WorkflowDeps): Promise<GenerationResult> {
  const run = await deps.runtime.runPlan(PLAN_NAME, input);
  return finalize(run, deps, { flowChecks: true, input });
}

/** Runs the fixed refine-resume skill as a single task with the chat history. Never rejects. */
export async function runRefine(
  input: RefineInput, history: ChatMessage[], deps: WorkflowDeps,
): Promise<GenerationResult> {
  const run = await deps.runtime.runSingleTask(REFINE_SKILL, input, history);
  return finalize(run, deps, { flowChecks: false, input });
}
