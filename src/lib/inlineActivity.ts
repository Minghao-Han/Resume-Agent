// Pure logic of the run activity shown inline in a chat (docs/design/frontend.md 8.2 and 9.2): the live status
// line, the step rows and the finished summary line, from the run view of a single-task run. Each page passes
// its own phrases.
import type { RunOutcome, RunView, StepEntry } from "./runView";

/** How one tool appears: its row label, its live phrase (without the trailing "…"), and how to read its key argument. */
export type ToolPhrase = { label: string; live: string; arg?: (args: string) => string | null };

/** A page's wording: the live line before the first step, and its tools. */
export type ActivityPhrases = { start: string; tools: Record<string, ToolPhrase> };

/** A finished run kept beside the assistant message it produced. `connectionLost`: the stream broke off. */
export type ChatActivity<R extends RunOutcome = RunOutcome> = { view: RunView<R>; connectionLost: boolean };

export type ActivityStatus = "running" | "succeeded" | "failed";

export type ActivityRow =
  | { kind: "thinking"; key: number; text: string }
  | {
    kind: "tool"; key: number; tool: string;
    /** A short human label, e.g. "读取 skill". */
    label: string;
    /** The key argument (e.g. the skill name), or null when there is none or it cannot be read. */
    arg: string | null;
    status: ActivityStatus;
    /** The argument preview as it came over the wire (possibly cut-off JSON). */
    args: string;
    /** The result preview; null while the call is still running. */
    result: string | null;
  };

export type ActivitySummary = { text: string; failed: boolean; error: string | null };

type SummaryResult = RunOutcome & { error?: string; usage?: { durationMs: number }; tasks?: Array<{ steps: number }> };

export const THINKING_LINE = "正在思考…";
const STARTING_LINE = "正在启动…";
/** The framework's own tool: it only shows up when a submission was rejected and the model has to fix it. */
const FRAMEWORK_TOOLS: Record<string, ToolPhrase> = {
  submit_result: { label: "提交结果", live: "正在整理结果" },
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

function describeTool(tool: string, args: string, phrases: ActivityPhrases): { label: string; live: string; arg: string | null } {
  const phrase = phrases.tools[tool] ?? FRAMEWORK_TOOLS[tool];
  if (!phrase) return { label: `调用 ${tool}`, live: `正在调用 ${tool}`, arg: null };
  return { label: phrase.label, live: phrase.live, arg: phrase.arg ? phrase.arg(args) : null };
}

/** The steps of the run's task (these runs have exactly one). */
function entriesOf(view: RunView<RunOutcome>): StepEntry[] {
  return view.tasks.at(-1)?.entries ?? [];
}

/** One row per thought and per tool call; a tool call and the result that follows it share a row. */
export function activityRows(view: RunView<RunOutcome>, phrases: ActivityPhrases): ActivityRow[] {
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
    const { label, arg } = describeTool(tool, args, phrases);
    const result = entry.kind === "observation" ? entry.text : null;
    const status: ActivityStatus = result === null ? "running" : entry.isError ? "failed" : "succeeded";
    rows.push({ kind: "tool", key: entry.seq, tool, label, arg, status, args, result });
  }
  return rows;
}

/** The one-line description of what the running run is doing right now. */
export function liveStatusLine(view: RunView<RunOutcome>, phrases: ActivityPhrases): string {
  if (view.phase === "idle") return STARTING_LINE;
  const entries = entriesOf(view);
  const last = entries.at(-1);
  if (!last) return phrases.start;
  if (last.kind !== "tool") return THINKING_LINE;
  const { live, arg } = describeTool(last.tool ?? "", last.text, phrases);
  return arg === null ? `${live}…` : `${live}:${arg}…`;
}

/** The step count of the summary: the framework's model rounds from the result, else the tool calls seen. */
function stepCount(view: RunView<SummaryResult>): number {
  const tasks = view.result?.tasks;
  if (tasks && tasks.length > 0) return tasks.reduce((sum, task) => sum + task.steps, 0);
  return entriesOf(view).filter((entry) => entry.kind === "tool").length;
}

/** The collapsed line of a finished run, e.g. "已完成 · 3 步 · 12 秒". */
export function activitySummary(view: RunView<SummaryResult>, connectionLost: boolean): ActivitySummary {
  const steps = stepCount(view);
  const failed = connectionLost || view.result?.status !== "succeeded";
  const status = connectionLost ? "连接中断" : failed ? "失败" : "已完成";
  const ms = view.result?.usage?.durationMs ?? view.tasks.at(-1)?.durationMs;
  const parts = [status];
  if (steps > 0) parts.push(`${steps} 步`);
  if (ms !== undefined && !connectionLost) parts.push(`${Math.max(1, Math.round(ms / 1000))} 秒`);
  const error = !connectionLost && failed ? view.result?.error ?? null : null;
  return { text: parts.join(" · "), failed, error };
}
