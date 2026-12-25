// One turn of the assistant drawer: a single-task run of the assistant skill with the skill tools.
import { z } from "zod";
import type { AgentRuntime, ChatMessage } from "@/lib/framework";
import type { AssistantResult } from "@/lib/assistantResult";
import { summarizeTasks } from "./resumeWorkflow";
import { ASSISTANT_SKILL } from "./skillCatalog";

const BAD_OUTPUT_ERROR = "助手的回复格式不正确。";

/** The run input the skill reads. `mentionedSkills`: the skills @-mentioned in `message`, the scope of this turn. */
export type AssistantInput = { message: string; mentionedSkills: string[] };

export type AssistantDeps = { runtime: Pick<AgentRuntime, "runSingleTask"> };

const outputSchema = z.object({ reply: z.string() });

/** Never rejects. The skill name is fixed here, never taken from a request. */
export async function runAssistant(input: AssistantInput, history: ChatMessage[], deps: AssistantDeps): Promise<AssistantResult> {
  const run = await deps.runtime.runSingleTask(ASSISTANT_SKILL, input, history);
  const tasks = summarizeTasks(run.resultMap);
  const usage = run.usage;
  if (run.status === "failed") return { status: "failed", error: run.error ?? "运行失败。", usage, tasks };
  const parsed = outputSchema.safeParse(run.output);
  if (!parsed.success) return { status: "failed", error: BAD_OUTPUT_ERROR, usage, tasks };
  return { status: "succeeded", reply: parsed.data.reply, usage, tasks };
}
