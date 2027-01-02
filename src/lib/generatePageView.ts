// Pure display helpers of the /generate page and its progress panel (docs/design/frontend.md §3).
import { errorInfo, errorText, type ErrorInfo } from "./errors";
import { GenerateError } from "./generateClient";
import type { GenerationNote, GenerationResult } from "./generationEvents";
import type { Translate } from "./i18n/translate";
import type { ModelTier, RunOutcome, RunView, TaskView } from "./runView";

const NUMBER_LOCALES: Record<Translate["locale"], string> = { zh: "zh-CN", en: "en-US" };

function count(n: number, t: Translate): string {
  return n.toLocaleString(NUMBER_LOCALES[t.locale]);
}

/** Seconds with one decimal, without a unit. */
function seconds(ms: number, t: Translate): string {
  return (ms / 1000).toLocaleString(NUMBER_LOCALES[t.locale], { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** The usage line of the right column; no cost is shown. */
export function usageLine(result: GenerationResult, t: Translate): string {
  const { durationMs, inputTokens, outputTokens } = result.usage;
  const parts = [
    t("generate.usage.duration", { seconds: seconds(durationMs, t) }),
    t("generate.usage.tokens", { input: count(inputTokens, t), output: count(outputTokens, t) }),
  ];
  if (result.pageCount !== null) parts.push(t("generate.usage.pages", { count: result.pageCount }));
  if (result.fillRatio !== null) parts.push(t("generate.usage.fill", { percent: Math.round(result.fillRatio * 100) }));
  return parts.join(" · ");
}

/** The text of one note the server attached to a generated resume. */
export function generationNoteText(note: GenerationNote, t: Translate): string {
  const items = note.items ?? [];
  switch (note.key) {
    case "overPageLimit": return t("generate.notes.overPageLimit", { count: items[0] });
    case "reviewIssues":
      return t("generate.notes.reviewIssues", { issues: items.map((issue) => t("generate.notes.issueLine", { issue })).join("\n") });
    case "reviewSkipped": return t("generate.notes.reviewSkipped");
    case "reviewFailed": return t("generate.notes.reviewFailed", { detail: items.join(t("common.clauseSeparator")) });
    case "compileFailed": return t("generate.notes.compileFailed", { errors: items.join(t("common.clauseSeparator")) });
    case "compileCheckFailed": return t("generate.notes.compileCheckFailed", { detail: items.join(t("common.clauseSeparator")) });
  }
}

/** The assistant message a finished run adds to the conversation: the model's explanation, then the server's notes. */
export function resultMessage(result: GenerationResult, t: Translate): string {
  if (result.status === "failed") {
    const reason = result.error ? t("run.result.failed", { reason: errorText(t, result.error) }) : t("run.result.failedUnknown");
    return `⚠️ ${reason}`;
  }
  const notes = result.notes ?? [];
  if (result.explanation === undefined && notes.length === 0) return t("generate.result.done");
  return [result.explanation ?? "", ...notes.map((note) => generationNoteText(note, t))].filter((part) => part.length > 0).join("\n\n");
}

export type GenerateErrorOutcome = { missing: string[] } | { error: ErrorInfo; connectionLost: boolean };

/** How the page reacts to a rejected request. `runStarted`: RUN_STARTED of this request had arrived. */
export function generateErrorOutcome(err: unknown, runStarted: boolean): GenerateErrorOutcome {
  if (!(err instanceof GenerateError)) return { error: errorInfo("UNEXPECTED_ERROR"), connectionLost: false };
  if (err.missing.length > 0) return { missing: err.missing };
  return { error: err.info, connectionLost: err.status === 0 && runStarted };
}

/** Which of the three models configured in /settings a task runs on, named as on the settings page. */
export function modelTierLabel(tier: ModelTier, t: Translate): string {
  return t(`run.task.tier.${tier}`);
}

export function taskStatusLabel(status: TaskView["status"], t: Translate): string {
  return t(`run.task.status.${status}`);
}

/** "3.2 s · 1,234 in / 567 out" for a finished task; null while it has not finished or when it was skipped. */
export function taskUsageText(task: TaskView, t: Translate): string | null {
  if (task.status === "skipped" || task.durationMs === undefined) return null;
  return t("run.task.usage", {
    seconds: seconds(task.durationMs, t), input: count(task.inputTokens ?? 0, t), output: count(task.outputTokens ?? 0, t),
  });
}

/** A task the user expanded or collapsed keeps that choice; otherwise it is open while running. */
export function isTaskExpanded(task: TaskView, userChoice: Readonly<Record<number, boolean>>): boolean {
  return userChoice[task.index] ?? task.status === "running";
}

/** True between RUN_STARTED and RUN_FINISHED. */
export function runInProgress(view: RunView<RunOutcome>): boolean {
  return view.phase === "planning" || view.phase === "resolving" || view.phase === "running";
}

/** How many tasks have ended (whatever the outcome) out of the plan; null until a task list exists. */
export function taskProgress(view: RunView<RunOutcome>): { finished: number; total: number } | null {
  if (view.tasks.length === 0) return null;
  const finished = view.tasks.filter((t) => t.status === "succeeded" || t.status === "failed" || t.status === "skipped").length;
  return { finished, total: view.tasks.length };
}

/**
 * The user message a "Generate" turn adds to the conversation. The job description stays in its own
 * box on the page and travels in the run input, so the conversation neither shows nor repeats it:
 * this stand-in only gives the model's later turns a first user message to follow. English, because
 * the model reads it.
 */
export const GENERATE_STAND_IN = "Generate a resume for the job description in the run input.";

/** Whether a message is the stand-in a "Generate" turn added: the chat does not show it. */
export function isGenerateMessage(message: { role: string; content: string }): boolean {
  return message.role === "user" && message.content === GENERATE_STAND_IN;
}
