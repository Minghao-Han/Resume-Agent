import { withTimeout } from "../withTimeout";
import { z } from "zod";
import type { AgentRuntime, ChatMessage, ResultMap, RunResult, TaskResult } from "@/lib/framework";
import { AppError, errorDetail, errorInfo, type ErrorCode, type ErrorInfo } from "@/lib/errors";
import type { GenerationNote, GenerationResult, TaskSummary } from "@/lib/generationEvents";
import type { InterfaceLanguage } from "./interfaceLanguage";
import { sanitizeTemplateSource } from "./templateSanitize";
import { MAX_HIGHLIGHT_IDS } from "./tools/dataTools";
import { createResumeIds, resumeIdsByInput } from "./tools/resumeIds";
import type { createResumeDrafts } from "./tools/resumeDrafts";
import { templateCapacityKey, type TemplateCapacityStore } from "./templateCapacity";
import type { ResumeData } from "./tools/resumeData";
import { checkDocument, compiledSource, type DocumentCheck, type TypstEngine } from "./typstCheck";

export const PLAN_NAME = "resume-generation";
/** The only skill the app runs through the single-task entry point (fixed here, never taken from a request). */
export const REFINE_SKILL = "refine-resume";
const ANALYZE_JD_SKILL = "analyze-jd";
/** Fallback when analysis ends without a valid submission. */
const REJECTED_SUBMISSION_CODE: ErrorCode = "TASK_STEPS_EXHAUSTED";
const REVIEW_SKILL = "review-resume";
const FIT_SKILL = "fit-resume";

/**
 * The run input every task of the run reads. `language` is the interface language: what the skills write
 * their user-visible text in (never the resume, whose language follows the saved data and the JD).
 */
export type GenerationInput = { jdText: string; jdIsUrl: boolean; templateId: string; language: InterfaceLanguage };
export type RefineInput = GenerationInput & { currentTypstSource: string; message: string };
export type WorkflowDeps = {
  runtime: Pick<AgentRuntime, "runPlan" | "runSingleTask">;
  engine: TypstEngine;
  data: ResumeData;
  resumeDrafts?: ReturnType<typeof createResumeDrafts>;
  templateCapacity?: { scope: string; store: TemplateCapacityStore };
};

const resumeMetadataSchema = z.object({
  company: z.string().default(""),
  role: z.string().default(""),
  explanation: z.string().default(""),
});
const resumeOutputSchema = resumeMetadataSchema.extend({ typstSource: z.string().min(1) });
const draftOutputSchema = resumeMetadataSchema.extend({
  draftId: z.string().min(1),
  highlightIds: z.array(z.string()).optional(),
});
const reviewOutputSchema = z.object({ issues: z.array(z.string()) });
const selectionsSchema = z.object({ selections: z.array(z.object({ highlightId: z.string(), reason: z.string().optional() })) });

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

/** Preserve specific analysis errors even when later dependent tasks were skipped. */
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

function meetsFitTarget({ ok, pageCount, fillRatio, remainingLines, layout }: Omit<DocumentCheck, "sanitizedSource">) {
  return ok && pageCount === 1 && fillRatio !== null &&
    (fillRatio >= 0.95 || (fillRatio >= 0.92 && remainingLines !== null && remainingLines <= 4)) &&
    layout?.overlap.status !== "suspected";
}

// Approximate wrapped lines, accounting for wide characters. Compilation decides the actual fit.
function bulletLines(text = ""): number {
  const width = Array.from(text.trim()).reduce((sum, char) => sum + (char.codePointAt(0)! >= 0x2e80 ? 2 : 1), 0);
  return Math.max(1, Math.ceil(width / 90));
}

async function finalize(
  run: RunResult, deps: WorkflowDeps, options: { flowChecks: boolean; input: GenerationInput },
): Promise<GenerationResult> {
  const tasks = summarizeTasks(run.resultMap);
  const usage = run.usage;
  const failed = (error: ErrorInfo): GenerationResult => ({ status: "failed", error, pageCount: null, fillRatio: null, usage, tasks });
  if (run.status === "failed") return failed(failureError(run.error, run.resultMap, options.input));

  const draftOutput = draftOutputSchema.safeParse(run.output).data;
  const outputSkill = options.flowChecks ? FIT_SKILL : REFINE_SKILL;
  const taskIndex = sortedEntries(run.resultMap).find(([, task]) => task.skill === outputSkill && task.status === "succeeded")?.[0];
  const draft = draftOutput && taskIndex !== undefined
    ? deps.resumeDrafts?.readFinal(run.runId, taskIndex, draftOutput.draftId)
    : undefined;
  const parsed = resumeOutputSchema.safeParse(draft
    ? { ...draftOutput, typstSource: draft.source }
    : deps.resumeDrafts ? undefined : run.output);
  if (!parsed.success) return failed(errorInfo("RESUME_OUTPUT_INVALID"));
  const resume = parsed.data;

  let typstSource = resume.typstSource;
  let pageCount: number | null = null;
  let fillRatio: number | null = null;
  const notes: GenerationNote[] = [];
  try {
    const check = draft?.diagnostics ?? await withTimeout(() => checkDocument(resume.typstSource, deps.engine));
    typstSource = draft?.source ?? compiledSource(resume.typstSource, check);
    pageCount = check.pageCount;
    fillRatio = check.fillRatio;
    if (options.flowChecks && check.ok && pageCount !== null && pageCount > 1) notes.push({ key: "overPageLimit", items: [String(pageCount)] });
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
 * Prepares the materials, runs the built-in plan, and post-processes its result.
 * Only the interface language is sent to the planner, which writes the visible task titles.
 */
export async function runGeneration(input: GenerationInput, deps: WorkflowDeps): Promise<GenerationResult> {
  const generatedAt = Date.now();
  const [experiences, profile, rawTemplate] = await withTimeout(() => Promise.all([
    deps.data.listExperiences(), deps.data.getProfile(), deps.data.getTemplateSource(input.templateId),
  ]));
  if (rawTemplate === null) throw new AppError("GENERATE_TEMPLATE_NOT_FOUND");
  const templateSource = sanitizeTemplateSource(rawTemplate);
  const aliases = createResumeIds();
  const candidates = aliases.project(experiences);
  const lineCosts = new Map(candidates.flatMap(e => e.highlights.map(h => [h.id, bulletLines(h.summary)] as const)));
  let bulletLineBudget = 20;
  const cache = deps.templateCapacity;
  const cacheKey = cache && templateCapacityKey(cache.scope, input.templateId, rawTemplate);
  const completions = new WeakMap<object, { output: unknown; skipModel: boolean; fallback: () => unknown }>();
  let highlightPriorities: Array<{ id: string; reason?: string }> = [];
  let runId: string | undefined;
  try {
    const run = await deps.runtime.runPlan(PLAN_NAME, input, {
      planningInput: { language: input.language },
      ...(deps.resumeDrafts ? {
        taskCompletion: (skill: string, prepared: unknown) =>
          skill === FIT_SKILL && prepared && typeof prepared === "object" ? completions.get(prepared) : undefined,
      } : {}),
      async prepareTaskInput(skill, upstream, context) {
        runId ??= context?.runId;
        switch (skill) {
          case "select-highlights": {
            const cached = cache && cacheKey ? await withTimeout(() => cache.store.read(cacheKey), 5_000).catch(() => null) : null;
            // Older records did not distinguish accepted layouts from recoverable drafts.
            const templateCapacity = cached?.pageCount === 1 && cached.bulletLines !== undefined ? cached : null;
            bulletLineBudget = templateCapacity?.bulletLines || bulletLineBudget;
            const prepared = { ...input, bulletLineBudget, experiences: candidates, ...(templateCapacity ? {
              templateCapacity: {
                highlightCount: templateCapacity.highlightCount, fillRatio: templateCapacity.fillRatio, pageCount: templateCapacity.pageCount,
              },
            } : {}) };
            resumeIdsByInput.set(prepared, aliases);
            return prepared;
          }
          case "generate-resume": {
            const selections = upstream.flatMap(({ output }) => selectionsSchema.safeParse(output).data?.selections ?? []);
            let linesLeft = bulletLineBudget;
            const ids: string[] = [];
            for (const id of new Set(selections.map(s => s.highlightId))) {
              const cost = lineCosts.get(id) ?? 1;
              if (ids.length > 0 && cost > linesLeft) continue;
              ids.push(id);
              linesLeft -= cost;
              if (ids.length === MAX_HIGHLIGHT_IDS) break;
            }
            const highlights = ids.length ? await deps.data.getHighlights(ids.map(aliases.storedHighlightId), ["resumeBullet"]) : [];
            const details = new Map(highlights.map((highlight) => [aliases.highlightId(highlight.id), highlight]));
            const reasons = new Map(selections.map(({ highlightId, reason }) => [highlightId, reason]));
            highlightPriorities = ids.filter((id) => details.has(id)).map((id) => ({ id, reason: reasons.get(id) }));
            const groups = new Map<string, { experience: (typeof highlights)[number]["experience"]; highlights: Array<{ id: string; resumeBullet?: string; reason?: string }> }>();
            for (const id of ids) {
              const detail = details.get(id);
              if (!detail) continue;
              const { experience, resumeBullet } = detail;
              const group = groups.get(experience.id) ?? { experience: { ...experience, id: aliases.experienceId(experience.id) }, highlights: [] };
              group.highlights.push({ id, resumeBullet, reason: reasons.get(id) });
              groups.set(experience.id, group);
            }
            const skills = new Map<string, string[]>();
            for (const { name, category } of profile.skills) {
              const names = skills.get(category) ?? [];
              names.push(name);
              skills.set(category, names);
            }
            const prepared = {
              ...input, profile: { ...profile, skills: Array.from(skills, ([category, names]) => ({ category, names })) },
              templateSource, highlights: [...groups.values()], missingHighlightIds: ids.filter((id) => !details.has(id)),
            };
            resumeIdsByInput.set(prepared, aliases);
            return prepared;
          }
          case FIT_SKILL: {
            const writing = upstream[0];
            const output = draftOutputSchema.parse(writing?.output);
            const prepared = { ...output, language: input.language, highlightPriorities };
            resumeIdsByInput.set(prepared, aliases);
            const drafts = deps.resumeDrafts;
            const draft = drafts?.prepareFit(context.runId, writing.index, output.draftId, prepared, context.taskIndex);
            if (!draft || !drafts) throw new Error("The writing draft is unavailable.");
            const { authoredSource, diagnostics } = draft;
            const fitInput = Object.assign(prepared, { authoredSource, diagnostics });
            const fits = meetsFitTarget(diagnostics);
            const acceptWritingDraft = () => drafts.resolveSubmission({ name: FIT_SKILL }, output, {
              ...context, skillName: FIT_SKILL, input: fitInput,
            });
            const fallback = () => {
              const best = drafts.selectFitFallback(context.runId, context.taskIndex, fitInput);
              return best
                ? { ...output, draftId: best.draftId, highlightIds: best.draft.highlightIds }
                : acceptWritingDraft();
            };
            completions.set(fitInput, {
              output: fits ? acceptWritingDraft() : output,
              skipModel: fits,
              fallback,
            });
            return fitInput;
          }
          case REVIEW_SKILL: {
            const fitted = upstream[0];
            const output = draftOutputSchema.safeParse(fitted?.output).data;
            const draft = output && deps.resumeDrafts?.readFinal(context.runId, fitted.index, output.draftId);
            if (deps.resumeDrafts && !draft) throw new Error("The selected fitting draft is unavailable.");
            return { ...input, templateSource, typstSource: draft?.source };
          }
          default: return input;
        }
      },
    });
    runId = run.runId;
    const result = await finalize(run, deps, { flowChecks: true, input });
    const output = draftOutputSchema.safeParse(run.output).data;
    const fitIndex = sortedEntries(run.resultMap).find(([, task]) => task.skill === FIT_SKILL && task.status === "succeeded")?.[0];
    const selected = output && fitIndex !== undefined ? deps.resumeDrafts?.readFinal(run.runId, fitIndex, output.draftId) : undefined;
    if (cache && cacheKey && selected?.highlightIds && meetsFitTarget(selected.diagnostics) &&
        result.status === "succeeded" && result.pageCount !== null && result.pageCount > 0 &&
        result.fillRatio !== null && Number.isFinite(result.fillRatio) && result.fillRatio > 0) {
      const { pageCount, fillRatio } = result;
      const highlightIds = selected.highlightIds;
      await withTimeout(() => cache.store.write(cacheKey, {
        bulletLines: highlightIds.reduce((sum, id) => sum + (lineCosts.get(id) ?? 1), 0),
        highlightCount: highlightIds.length, pageCount, fillRatio, generatedAt,
      })).catch(() => {});
    }
    return result;
  } finally {
    if (runId !== undefined) deps.resumeDrafts?.release(runId);
  }
}

/** Runs the fixed refine-resume skill as a single task with the chat history. */
export async function runRefine(
  input: RefineInput, history: ChatMessage[], deps: WorkflowDeps,
): Promise<GenerationResult> {
  const profile = await withTimeout(() => deps.data.getProfile());
  const run = await deps.runtime.runSingleTask(REFINE_SKILL, { ...input, profile }, history);
  try {
    return await finalize(run, deps, { flowChecks: false, input });
  } finally {
    deps.resumeDrafts?.release(run.runId);
  }
}
