// Shared by server and browser: the result of one assistant drawer turn.
import { z } from "zod";
import { errorInfoSchema, type ErrorInfo } from "./errors";
import { taskSummarySchema, type TaskSummary } from "./generationEvents";

/** The RUN_FINISHED data of POST /api/assistant. A succeeded turn always has `reply`. */
export type AssistantResult = {
  status: "succeeded" | "failed"; error?: ErrorInfo; reply?: string;
  usage: { durationMs: number; inputTokens: number; outputTokens: number };
  tasks: TaskSummary[];
};

export const assistantResultSchema: z.ZodType<AssistantResult> = z.object({
  status: z.enum(["succeeded", "failed"]),
  error: errorInfoSchema.optional(),
  reply: z.string().optional(),
  usage: z.object({ durationMs: z.number(), inputTokens: z.number(), outputTokens: z.number() }),
  tasks: z.array(taskSummarySchema),
});
