import type { ErrorInfo } from "../errors";

export type ModelTier = "fast" | "standard" | "strong";
export type JsonSchema = Record<string, unknown>;
export type Usage = { inputTokens: number; outputTokens: number };
export type TaskStatus = "succeeded" | "failed" | "skipped";
export type TaskResult = {
  status: TaskStatus;
  title: string;
  skill: string;
  output?: unknown;
  /** Why the task failed or was skipped: a code for the page to turn into text. */
  error?: ErrorInfo;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  steps: number;
};
export type ResultMap = Map<number, TaskResult>;
export type PlanTask = { index: number; title: string; instruction: string; dependsOn: number[] };
export type Plan = { tasks: PlanTask[] };
export type DepResult = { index: number; title: string; output: unknown };
export type ChatMessage = { role: "user" | "assistant"; content: string };
export type LlmToolSpec = { name: string; description: string; parameters: JsonSchema };
