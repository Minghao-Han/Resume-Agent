// Shared by server and browser: no server-only imports.
import { z } from "zod";
import { errorInfoSchema, type ErrorInfo } from "./errors";

export type TaskSummary = {
  index: number; title: string; skill: string; status: "succeeded" | "failed" | "skipped"; error?: ErrorInfo;
  durationMs: number; inputTokens: number; outputTokens: number; steps: number;
};

export const taskSummarySchema: z.ZodType<TaskSummary> = z.object({
  index: z.number().int(),
  title: z.string(),
  skill: z.string(),
  status: z.enum(["succeeded", "failed", "skipped"]),
  error: errorInfoSchema.optional(),
  durationMs: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  steps: z.number(),
});

export const GENERATION_NOTE_KEYS = ["overPageLimit", "reviewIssues", "reviewSkipped", "reviewFailed", "compileFailed", "compileCheckFailed"] as const;

/**
 * Something the server has to tell about a generated resume, for the page to word: `key` names a message
 * under `generate.notes`. `items` is untranslated text that goes into it:
 * - reviewIssues: the issues the reviewer model wrote, one per item;
 * - compileFailed: the compiler's messages, one per item;
 * - reviewFailed, compileCheckFailed: one item, the technical message of what went wrong;
 * - reviewSkipped: none.
 */
export type GenerationNote = { key: (typeof GENERATION_NOTE_KEYS)[number]; items?: string[] };

export const generationNoteSchema: z.ZodType<GenerationNote> = z.object({
  key: z.enum(GENERATION_NOTE_KEYS),
  items: z.array(z.string()).optional(),
});

/** `explanation` is the model's own text; `notes` are present (possibly empty) on a succeeded result. */
export type GenerationResult = {
  status: "succeeded" | "failed"; error?: ErrorInfo;
  typstSource?: string; company?: string; role?: string; explanation?: string; notes?: GenerationNote[];
  pageCount: number | null; fillRatio: number | null;
  usage: { durationMs: number; inputTokens: number; outputTokens: number };
  tasks: TaskSummary[];
};

export const generationResultSchema: z.ZodType<GenerationResult> = z.object({
  status: z.enum(["succeeded", "failed"]),
  error: errorInfoSchema.optional(),
  typstSource: z.string().optional(),
  company: z.string().optional(),
  role: z.string().optional(),
  explanation: z.string().optional(),
  notes: z.array(generationNoteSchema).optional(),
  pageCount: z.number().nullable(),
  fillRatio: z.number().nullable(),
  usage: z.object({ durationMs: z.number(), inputTokens: z.number(), outputTokens: z.number() }),
  tasks: z.array(taskSummarySchema),
});

/** Tool arguments, tool results and task outputs reach the browser as previews of at most this many characters. */
export const UI_PREVIEW_CHARS = 500;

export const WIRE_EVENT_TYPES = [
  "RUN_STARTED", "PLAN_READY", "SKILLS_RESOLVED", "TASK_STARTED", "AGENT_THINKING",
  "TOOL_INVOKED", "TOOL_OBSERVATION", "TASK_COMPLETED", "RUN_FINISHED",
] as const;

/** One server-sent event of a generation run. RUN_FINISHED is the last one; its `data` is a GenerationResult. */
export type WireEvent = {
  type: (typeof WIRE_EVENT_TYPES)[number]; seq: number; ts: string; taskIndex?: number; data: Record<string, unknown>;
};

export const wireEventSchema: z.ZodType<WireEvent> = z.object({
  type: z.enum(WIRE_EVENT_TYPES),
  seq: z.number().int(),
  ts: z.string(),
  taskIndex: z.number().int().optional(),
  data: z.record(z.string(), z.unknown()),
});
