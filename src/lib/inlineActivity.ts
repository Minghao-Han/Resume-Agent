// Pure logic of the run activity shown inline in a chat (docs/design/frontend.md 8.2 and 9.2): the live status
// line, the step rows and the finished summary line, from the run view of a single-task run. Each page passes
// its own phrases.
import type { ErrorInfo } from "./errors";
import type { MessageKey, Translate } from "./i18n/translate";
import type { RunOutcome, RunView, StepEntry } from "./runView";

/**
 * How one tool appears, as message keys: its row label, its live line, and, for a tool with a key argument,
 * how to read it (`arg`) and the live line that names it (`liveArg`, with an `{arg}` placeholder).
 */
export type ToolPhrase = { label: MessageKey; live: MessageKey; liveArg?: MessageKey; arg?: (args: string) => string | null };

/** A page's wording, as message keys: the live line before the first step, and its tools. */
export type ActivityPhrases = { start: MessageKey; tools: Record<string, ToolPhrase> };

/** A finished run kept beside the assistant message it produced. `connectionLost`: the stream broke off. */
export type ChatActivity<R extends RunOutcome = RunOutcome> = { view: RunView<R>; connectionLost: boolean };

export type ActivityStatus = "running" | "succeeded" | "failed";

export type ActivityRow =
  | { kind: "thinking"; key: number; text: string }
  | {
    kind: "tool"; key: number; tool: string;
    /** A short human label in the interface language, e.g. "Read skill". */
    label: string;
    /** The key argument (e.g. the skill name), or null when there is none or it cannot be read. */
    arg: string | null;
    status: ActivityStatus;
    /** The argument preview as it came over the wire (possibly cut-off JSON). */
    args: string;
    /** The result preview; null while the call is still running. */
    result: string | null;
  };

export type ActivitySummary = { text: string; failed: boolean; error: ErrorInfo | null };

type SummaryResult = RunOutcome & { error?: ErrorInfo; usage?: { durationMs: number }; tasks?: Array<{ steps: number }> };

export const THINKING_LINE: MessageKey = "chat.activity.thinking";
const STARTING_LINE: MessageKey = "chat.activity.starting";
/** The framework's own tool: it only shows up when a submission was rejected and the model has to fix it. */
const FRAMEWORK_TOOLS: Record<string, ToolPhrase> = {
  submit_result: { label: "chat.activity.submitResult", live: "chat.activity.submitResultLive" },
};

// A complete `"name": "<string>"` member; a cut-off string does not match because the closing quote is missing.
const NAME_MEMBER = /"name"\s*:\s*("(?:[^"\\]|\\.)*")/;

/** The `name` argument of a tool call's argument preview, or null when it is missing or cut off. Never throws. */
export function skillNameArg(args: string): string | null {
  let name: unknown;
  try {
    name = (JSON.parse(args) as { name?: unknown } | null)?.name;
  } catch {
    const match = NAME_MEMBER.exec(args);
    if (!match) return null;
    try {
      name = JSON.parse(match[1]);
    } catch {
      return null;
    }
  }
  return typeof name === "string" && name !== "" ? name : null;
}

/** Complete JSON arguments indented for reading; anything else (cut-off previews) as it came. */
export function prettyArgs(args: string): string {
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}

/** `live` is the whole live line, with the argument when the tool has one and it can be read. */
function describeTool(tool: string, args: string, phrases: ActivityPhrases, t: Translate): { label: string; live: string; arg: string | null } {
  const phrase = phrases.tools[tool] ?? FRAMEWORK_TOOLS[tool];
  if (!phrase) return { label: t("chat.activity.tool", { tool }), live: t("chat.activity.toolLive", { tool }), arg: null };
  const arg = phrase.arg ? phrase.arg(args) : null;
  const live = arg !== null && phrase.liveArg ? t(phrase.liveArg, { arg }) : t(phrase.live);
  return { label: t(phrase.label), live, arg };
}

/** The steps of the run's task (these runs have exactly one). */
function entriesOf(view: RunView<RunOutcome>): StepEntry[] {
  return view.tasks.at(-1)?.entries ?? [];
}

/** One row per thought and per tool call; a tool call and the result that follows it share a row. */
export function activityRows(view: RunView<RunOutcome>, phrases: ActivityPhrases, t: Translate): ActivityRow[] {
  const rows: ActivityRow[] = [];
  for (const entry of entriesOf(view)) {
    if (entry.kind === "thinking") {
      rows.push({ kind: "thinking", key: entry.seq, text: entry.text });
      continue;
    }
    const tool = entry.tool ?? "";
    const last = rows.at(-1);
    if (entry.kind === "observation" && last?.kind === "tool" && last.result === null && last.tool === tool) {
      last.result = entry.text;
      last.status = entry.isError ? "failed" : "succeeded";
      continue;
    }
    const args = entry.kind === "tool" ? entry.text : "";
    const { label, arg } = describeTool(tool, args, phrases, t);
    const result = entry.kind === "observation" ? entry.text : null;
    const status: ActivityStatus = result === null ? "running" : entry.isError ? "failed" : "succeeded";
    rows.push({ kind: "tool", key: entry.seq, tool, label, arg, status, args, result });
  }
  return rows;
}

/** The one-line description of what the running run is doing right now. */
export function liveStatusLine(view: RunView<RunOutcome>, phrases: ActivityPhrases, t: Translate): string {
  if (view.phase === "idle") return t(STARTING_LINE);
  const entries = entriesOf(view);
  const last = entries.at(-1);
  if (!last) return t(phrases.start);
  if (last.kind !== "tool") return t(THINKING_LINE);
  return describeTool(last.tool ?? "", last.text, phrases, t).live;
}

/** The step count of the summary: the framework's model rounds from the result, else the tool calls seen. */
function stepCount(view: RunView<SummaryResult>): number {
  const tasks = view.result?.tasks;
  if (tasks && tasks.length > 0) return tasks.reduce((sum, task) => sum + task.steps, 0);
  return entriesOf(view).filter((entry) => entry.kind === "tool").length;
}

/** The collapsed line of a finished run, e.g. "Done · 3 steps · 12 s"; `error` is for the caller to word. */
export function activitySummary(view: RunView<SummaryResult>, connectionLost: boolean, t: Translate): ActivitySummary {
  const steps = stepCount(view);
  const failed = connectionLost || view.result?.status !== "succeeded";
  const status = t(connectionLost ? "chat.activity.summary.connectionLost" : failed ? "chat.activity.summary.failed" : "chat.activity.summary.succeeded");
  const ms = view.result?.usage?.durationMs ?? view.tasks.at(-1)?.durationMs;
  const parts = [status];
  if (steps > 0) parts.push(t("chat.activity.summary.steps", { count: steps }));
  if (ms !== undefined && !connectionLost) parts.push(t("chat.activity.summary.seconds", { count: Math.max(1, Math.round(ms / 1000)) }));
  const error = !connectionLost && failed ? view.result?.error ?? null : null;
  return { text: parts.join(" · "), failed, error };
}
