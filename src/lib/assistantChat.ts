// Pure logic of the assistant drawer (docs/design/frontend.md, 助手抽屉) and its stream client.
import { z } from "zod";
import { assistantResultSchema, type AssistantResult } from "./assistantResult";
import type { WireEvent } from "./generationEvents";
import { streamRun, type StreamOptions } from "./generateClient";
import { skillNameArg, THINKING_LINE, type ActivityPhrases } from "./inlineActivity";
import { createRunViewReducer } from "./runView";

const ENDPOINT = "/api/assistant";
const NO_RESULT = "没有收到有效的回复";
/** The framework only shows the model the last 20 messages (HISTORY_LIMIT); sending more only risks the size limit. */
const SENT_HISTORY = 20;

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type MentionItem = { id: string; label: string };
/** The body of POST /api/assistant. */
export type AssistantRequest = { message: string; mentionedSkills: string[]; history: ChatMessage[] };
export type AssistantOutcome = { message: string; toast: string | null };

const chatMessageSchema = z.object({ role: z.enum(["user", "assistant"]), content: z.string() });
// The old format also had a CLI `sessionId`; it is dropped (zod strips unknown keys).
const storedSchema = z.object({ messages: z.array(chatMessageSchema) });
const mentionablesSchema = z.array(z.object({ id: z.string(), label: z.string() }));

/** The conversation saved in localStorage, or none when there is nothing usable. */
export function readStoredMessages(raw: string | null): ChatMessage[] {
  if (raw === null) return [];
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }
  const parsed = storedSchema.safeParse(json);
  return parsed.success ? parsed.data.messages : [];
}

/** Only role and content: what the drawer keeps beside a message (its run activity) is neither saved nor sent. */
function plain(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(({ role, content }) => ({ role, content }));
}

export function storedState(messages: ChatMessage[]): string {
  return JSON.stringify({ messages: plain(messages) });
}

/** ChatPanel's mention ids that name a skill of the list, once each. */
export function mentionedSkills(ids: string[], mentionables: MentionItem[]): string[] {
  const known = new Set(mentionables.map((m) => m.id));
  return [...new Set(ids.filter((id) => known.has(id)))];
}

/** One turn: the message, what it @-mentions, and the conversation before it. */
export function assistantRequest(
  messages: ChatMessage[], text: string, mentionedIds: string[], mentionables: MentionItem[],
): AssistantRequest {
  return { message: text, mentionedSkills: mentionedSkills(mentionedIds, mentionables), history: plain(messages.slice(-SENT_HISTORY)) };
}

/** The assistant message a finished turn adds. `null`: RUN_FINISHED arrived without a result of the expected shape. */
export function assistantOutcome(result: AssistantResult | null): AssistantOutcome {
  if (result?.status === "succeeded" && result.reply !== undefined) return { message: result.reply, toast: null };
  const reason = `运行失败:${result?.error ?? NO_RESULT}`;
  return { message: `⚠️ ${reason}`, toast: reason };
}

/** The @-mention list from GET /api/assistant/mentionables; anything unexpected gives no suggestions. */
export function parseMentionables(data: unknown): MentionItem[] {
  const parsed = mentionablesSchema.safeParse(data);
  return parsed.success ? parsed.data : [];
}

/** The progress-panel reducer of the drawer: RUN_FINISHED carries an AssistantResult. */
export const reduceAssistantRunView = createRunViewReducer(assistantResultSchema);

/** How the drawer's inline run activity names the assistant's skill tools. */
export const ASSISTANT_ACTIVITY: ActivityPhrases = {
  start: THINKING_LINE,
  tools: {
    list_skills: { label: "查看 skill 列表", live: "正在查看 skill 列表" },
    read_skill: { label: "读取 skill", live: "正在读取 skill", arg: skillNameArg },
    write_skill: { label: "写入 skill", live: "正在写入 skill", arg: skillNameArg },
    delete_skill: { label: "删除 skill", live: "正在删除 skill", arg: skillNameArg },
  },
};

export function streamAssistant(body: AssistantRequest, onEvent: (event: WireEvent) => void, opts?: StreamOptions): Promise<void> {
  return streamRun(ENDPOINT, body, onEvent, opts);
}
