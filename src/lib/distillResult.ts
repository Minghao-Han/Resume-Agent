// Shared by server and browser: the result of one highlight-extraction turn on /experience.
import { z } from "zod";
import { errorInfoSchema, type ErrorInfo } from "./errors";
import { taskSummarySchema, type TaskSummary } from "./generationEvents";

/** One STAR-Q highlight as the extract-highlights skill submits it; field names match the saved Highlight. */
export type HighlightResult = {
  title: string; situation: string; task: string; action: string; result: string; quantify: string;
  resumeBullet: string; tags: string[]; skills: string[];
};

export const highlightResultSchema: z.ZodType<HighlightResult> = z.object({
  title: z.string(),
  situation: z.string(),
  task: z.string(),
  action: z.string(),
  result: z.string(),
  quantify: z.string(),
  resumeBullet: z.string(),
  tags: z.array(z.string()),
  skills: z.array(z.string()),
});

/** The RUN_FINISHED data of POST /api/experience/distill. A succeeded turn always has `reply` and `highlights`. */
export type DistillResult = {
  status: "succeeded" | "failed"; error?: ErrorInfo;
  reply?: string; highlights?: HighlightResult[];
  usage: { durationMs: number; inputTokens: number; outputTokens: number };
  tasks: TaskSummary[];
};

export const distillResultSchema: z.ZodType<DistillResult> = z.object({
  status: z.enum(["succeeded", "failed"]),
  error: errorInfoSchema.optional(),
  reply: z.string().optional(),
  highlights: z.array(highlightResultSchema).optional(),
  usage: z.object({ durationMs: z.number(), inputTokens: z.number(), outputTokens: z.number() }),
  tasks: z.array(taskSummarySchema),
});
