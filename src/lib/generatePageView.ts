// Pure display helpers of the /generate page and its progress panel (docs/design/frontend.md §3).
import { GenerateError } from "./generateClient";
import type { GenerationResult } from "./generationEvents";
import type { ModelTier, RunOutcome, RunView, TaskView } from "./runView";

const UNEXPECTED_ERROR = "出错了,请重试。";

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} 秒`;
}

/** The usage line of the right column; no cost is shown. */
export function usageLine(result: GenerationResult): string {
  const { durationMs, inputTokens, outputTokens } = result.usage;
  let line = `本次耗时 ${seconds(durationMs)} · tokens 输入 ${count(inputTokens)} / 输出 ${count(outputTokens)}`;
  if (result.pageCount !== null) line += ` · ${result.pageCount} 页`;
  if (result.fillRatio !== null) line += ` · 填充约 ${Math.round(result.fillRatio * 100)}%`;
  return line;
}

/** The assistant message a finished run adds to the conversation. */
export function resultMessage(result: GenerationResult): string {
  if (result.status === "failed") return `⚠️ 运行失败:${result.error ?? "未知原因"}`;
  return result.explanation ?? "已生成简历。";
}

export type GenerateErrorOutcome = { missing: string[] } | { message: string; connectionLost: boolean };

/** How the page reacts to a rejected request. `runStarted`: RUN_STARTED of this request had arrived. */
export function generateErrorOutcome(err: unknown, runStarted: boolean): GenerateErrorOutcome {
  if (!(err instanceof GenerateError)) return { message: UNEXPECTED_ERROR, connectionLost: false };
  if (err.missing.length > 0) return { missing: err.missing };
  return { message: err.message, connectionLost: err.status === 0 && runStarted };
}

const TIER_LABELS: Record<ModelTier, string> = { fast: "快速模型", standard: "标准模型", strong: "强模型" };

/** Which of the three models configured in /settings a task runs on, named as on the settings page. */
export function modelTierLabel(tier: ModelTier): string {
  return TIER_LABELS[tier];
}

const STATUS_LABELS: Record<TaskView["status"], string> = {
  pending: "等待", running: "进行中", succeeded: "完成", failed: "失败", skipped: "已跳过",
};

export function taskStatusLabel(status: TaskView["status"]): string {
  return STATUS_LABELS[status];
}

/** "3.2 秒 · 输入 1,234 / 输出 567" for a finished task; null while it has not finished or when it was skipped. */
export function taskUsageText(task: TaskView): string | null {
  if (task.status === "skipped" || task.durationMs === undefined) return null;
  return `${seconds(task.durationMs)} · 输入 ${count(task.inputTokens ?? 0)} / 输出 ${count(task.outputTokens ?? 0)}`;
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
