import { z } from "zod";
import type { AgentRuntime, ChatMessage, ResultMap, RunResult, TaskResult } from "@/lib/framework";
import type { GenerationResult, TaskSummary } from "@/lib/generationEvents";
import { checkKeywordCoverage, formatKeywordGaps } from "./keywordCoverage";
import type { ResumeData } from "./tools/resumeData";
import { checkDocument, type TypstEngine } from "./typstCheck";

export const PLAN_NAME = "resume-generation";
/** The only skill the app runs through the single-task entry point (fixed here, never taken from a request). */
export const REFINE_SKILL = "refine-resume";
const READ_JD_SKILL = "read-jd";
const REVIEW_SKILL = "review-resume";

export const URL_UNREADABLE_ERROR = "无法读取该链接的内容,请改为直接粘贴 JD 文本。";
const BAD_OUTPUT_ERROR = "生成结果的格式不正确,无法取出简历源码。";
const REVIEW_SKIPPED_NOTE = "已跳过检查结果(流程里没有成功的 review-resume 任务)。";
const KEYWORDS_SKIPPED_NOTE = "已跳过关键词覆盖检查(流程里没有成功的 read-jd 任务)。";
/** Framework task errors that say nothing about the cause (step budget used up, timeout). */
const GENERIC_TASK_ERRORS = [/^步数用尽/, /^任务超时/];

export type GenerationInput = { jdText: string; jdIsUrl: boolean; templateId: string };
export type RefineInput = GenerationInput & { currentTypstSource: string; message: string };
export type WorkflowDeps = {
  runtime: Pick<AgentRuntime, "runPlan" | "runSingleTask">;
  engine: TypstEngine;
  data: Pick<ResumeData, "listExperiences">;
};

const resumeOutputSchema = z.object({
  typstSource: z.string().min(1),
  company: z.string().default(""),
  role: z.string().default(""),
  explanation: z.string().default(""),
});
const readJdOutputSchema = z.object({ jdText: z.string().min(1) });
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
 * The error shown for a failed run. When reading a JD link failed with a generic framework error,
 * the clear "paste the text instead" message replaces it.
 */
export function failureMessage(runError: string | undefined, resultMap: ResultMap, jdIsUrl: boolean): string {
  const fallback = runError ?? "运行失败。";
  if (!jdIsUrl) return fallback;
  const readJdFailed = sortedEntries(resultMap).some(
    ([, r]) => r.skill === READ_JD_SKILL && r.status === "failed" && r.error !== undefined
      && GENERIC_TASK_ERRORS.some((re) => re.test(r.error ?? "")),
  );
  return readJdFailed ? URL_UNREADABLE_ERROR : fallback;
}

async function flowNotes(run: RunResult, typstSource: string, deps: WorkflowDeps): Promise<string[]> {
  const notes: string[] = [];
  try {
    const review = taskOutput(run.resultMap, REVIEW_SKILL, reviewOutputSchema);
    if (!review) notes.push(REVIEW_SKIPPED_NOTE);
    else if (review.issues.length > 0) notes.push(`检查发现的问题:\n${review.issues.map((i) => `- ${i}`).join("\n")}`);
  } catch (err) {
    notes.push(`整理检查结果出错:${errorMessage(err)}`);
  }
  try {
    const readJd = taskOutput(run.resultMap, READ_JD_SKILL, readJdOutputSchema);
    if (!readJd) notes.push(KEYWORDS_SKIPPED_NOTE);
    else {
      const experiences = await deps.data.listExperiences();
      const note = formatKeywordGaps(checkKeywordCoverage(readJd.jdText, experiences, typstSource));
      if (note) notes.push(note.trim());
    }
  } catch (err) {
    notes.push(`关键词覆盖检查出错:${errorMessage(err)}`);
  }
  return notes;
}

async function finalize(
  run: RunResult, deps: WorkflowDeps, options: { flowChecks: boolean; jdIsUrl: boolean },
): Promise<GenerationResult> {
  const tasks = summarizeTasks(run.resultMap);
  const usage = run.usage;
  const failed = (error: string): GenerationResult => ({ status: "failed", error, pageCount: null, fillRatio: null, usage, tasks });
  if (run.status === "failed") return failed(failureMessage(run.error, run.resultMap, options.jdIsUrl));

  const parsed = resumeOutputSchema.safeParse(run.output);
  if (!parsed.success) return failed(BAD_OUTPUT_ERROR);
  const resume = parsed.data;

  let typstSource = resume.typstSource;
  let pageCount: number | null = null;
  let fillRatio: number | null = null;
  const notes: string[] = [];
  try {
    const check = await checkDocument(resume.typstSource, deps.engine);
    typstSource = check.sanitizedSource;
    pageCount = check.pageCount;
    fillRatio = check.fillRatio;
    if (!check.ok) notes.push(`最终源码未能编译:${check.errors.join(";")}`);
  } catch (err) {
    notes.push(`编译检查出错:${errorMessage(err)}`);
  }
  if (options.flowChecks) notes.push(...(await flowNotes(run, typstSource, deps)));

  const explanation = [resume.explanation, ...notes].filter((part) => part.length > 0).join("\n\n");
  return {
    status: "succeeded", typstSource, company: resume.company, role: resume.role, explanation,
    pageCount, fillRatio, usage, tasks,
  };
}

/** Runs the built-in resume-generation plan and post-processes its result. Never rejects. */
export async function runGeneration(input: GenerationInput, deps: WorkflowDeps): Promise<GenerationResult> {
  const run = await deps.runtime.runPlan(PLAN_NAME, input);
  return finalize(run, deps, { flowChecks: true, jdIsUrl: input.jdIsUrl });
}

/** Runs the fixed refine-resume skill as a single task with the chat history. Never rejects. */
export async function runRefine(
  input: RefineInput, history: ChatMessage[], deps: WorkflowDeps,
): Promise<GenerationResult> {
  const run = await deps.runtime.runSingleTask(REFINE_SKILL, input, history);
  return finalize(run, deps, { flowChecks: false, jdIsUrl: input.jdIsUrl });
}
