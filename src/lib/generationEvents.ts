// Shared by server and browser: no server-only imports.
import { z } from "zod";

export type TaskSummary = {
  index: number; title: string; skill: string; status: "succeeded" | "failed" | "skipped"; error?: string;
  durationMs: number; inputTokens: number; outputTokens: number; steps: number;
};

export const taskSummarySchema: z.ZodType<TaskSummary> = z.object({
  index: z.number().int(),
  title: z.string(),
  skill: z.string(),
  status: z.enum(["succeeded", "failed", "skipped"]),
  error: z.string().optional(),
  durationMs: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  steps: z.number(),
});

export type GenerationResult = {
  status: "succeeded" | "failed"; error?: string;
  typstSource?: string; company?: string; role?: string; explanation?: string;
  pageCount: number | null; fillRatio: number | null;
  usage: { durationMs: number; inputTokens: number; outputTokens: number };
  tasks: TaskSummary[];
};

export const generationResultSchema: z.ZodType<GenerationResult> = z.object({
  status: z.enum(["succeeded", "failed"]),
  error: z.string().optional(),
  typstSource: z.string().optional(),
  company: z.string().optional(),
  role: z.string().optional(),
  explanation: z.string().optional(),
  pageCount: z.number().nullable(),
  fillRatio: z.number().nullable(),
  usage: z.object({ durationMs: z.number(), inputTokens: z.number(), outputTokens: z.number() }),
  tasks: z.array(taskSummarySchema),
});
