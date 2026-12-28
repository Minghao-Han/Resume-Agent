// One turn of the /experience highlight extraction: a single-task run of the extract-highlights skill.
import { z } from "zod";
import type { AgentRuntime, ChatMessage } from "@/lib/framework";
import { errorInfo } from "@/lib/errors";
import { highlightResultSchema, type DistillResult, type HighlightResult } from "@/lib/distillResult";
import type { InterfaceLanguage } from "./interfaceLanguage";
import { summarizeTasks } from "./resumeWorkflow";

/** The only skill this flow runs (fixed here, never taken from a request). */
export const EXTRACT_SKILL = "extract-highlights";

/** The run input the skill reads. `message` is empty on the first extraction from `rawInput`. */
export type DistillInput = {
  experience: { type: "intern" | "project"; title: string; org: string; rawInput: string };
  message: string;
  /** The highlights as they are on the page now (with the user's manual edits); `index` is the list position. */
  currentHighlights: Array<{ index: number } & HighlightResult>;
  /** Indexes the user @-mentioned: only those highlights are to be changed. */
  mentionedIndexes: number[];
  /** The interface language: what the reply is written in when the user wrote no message to match. */
  language: InterfaceLanguage;
};

export type DistillDeps = { runtime: Pick<AgentRuntime, "runSingleTask"> };

const outputSchema = z.object({ reply: z.string(), highlights: z.array(highlightResultSchema) });

/** Never rejects. */
export async function runDistill(input: DistillInput, history: ChatMessage[], deps: DistillDeps): Promise<DistillResult> {
  const run = await deps.runtime.runSingleTask(EXTRACT_SKILL, input, history);
  const tasks = summarizeTasks(run.resultMap);
  const usage = run.usage;
  if (run.status === "failed") return { status: "failed", error: run.error ?? errorInfo("RUN_FAILED"), usage, tasks };
  const parsed = outputSchema.safeParse(run.output);
  if (!parsed.success) return { status: "failed", error: errorInfo("DISTILL_OUTPUT_INVALID"), usage, tasks };
  return { status: "succeeded", reply: parsed.data.reply, highlights: parsed.data.highlights, usage, tasks };
}
