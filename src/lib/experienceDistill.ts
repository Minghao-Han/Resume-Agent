// Pure logic of the /experience highlight extraction (docs/design/frontend.md §6) and its stream client.
import { distillResultSchema, type DistillResult, type HighlightResult } from "./distillResult";
import { errorInfo, errorText } from "./errors";
import type { WireEvent } from "./generationEvents";
import { streamRun, type StreamOptions } from "./generateClient";
import type { Translate } from "./i18n/translate";
import { THINKING_LINE, type ActivityPhrases } from "./inlineActivity";
import { createRunViewReducer } from "./runView";

const ENDPOINT = "/api/experience/distill";
/** The framework only shows the model the last 20 messages (HISTORY_LIMIT); sending more only risks the size limit. */
const SENT_HISTORY = 20;

type ChatMessage = { role: "user" | "assistant"; content: string };

/** The parts of the experience being edited that a turn reads or changes. */
export type DistillDraft = {
  type: "intern" | "project"; title: string; org: string; rawInput: string;
  highlights: Array<HighlightResult & { id?: string }>;
  chatHistory: ChatMessage[];
};

/** The body of POST /api/experience/distill. */
export type DistillRequest = {
  experience: { type: "intern" | "project"; title: string; org: string; rawInput: string };
  message: string;
  highlights: HighlightResult[];
  mentionedIndexes: number[];
  history: ChatMessage[];
};

export type DistillOutcome = { highlights: HighlightResult[] | null; message: string; toast: string | null };

function experienceOf(draft: DistillDraft): DistillRequest["experience"] {
  return { type: draft.type, title: draft.title, org: draft.org, rawInput: draft.rawInput };
}

/** What the model sees in place of an extraction message: the raw text already travels in the run input every turn. */
export const EXTRACT_STAND_IN = "Extract the highlights of this experience. Its raw text is in the run input.";

function recentHistory(draft: DistillDraft): ChatMessage[] {
  return draft.chatHistory
    .slice(-SENT_HISTORY)
    .map((message) => (isExtractMessage(message) ? { ...message, content: EXTRACT_STAND_IN } : message));
}

/** The user message a "Distill highlights" turn adds to the conversation; the model reads it, so it is English. */
export function extractMessage(draft: DistillDraft): string {
  return `Type: ${draft.type}\nTitle: ${draft.title}\nOrganization: ${draft.org}\n\nRaw description:\n${draft.rawInput}`;
}

// The shape extractMessage produces; the title and organization inputs are single-line.
const EXTRACT_MESSAGE = /^Type: (?:intern|project)\nTitle: [^\n]*\nOrganization: [^\n]*\n\nRaw description:\n/;

/** Whether a message is one "Distill highlights" added (the pasted experience): the chat does not show it. */
export function isExtractMessage(message: ChatMessage): boolean {
  return message.role === "user" && EXTRACT_MESSAGE.test(message.content);
}

/** "Distill highlights": a fresh extraction from the raw text; the conversation so far goes along as history. */
export function extractRequest(draft: DistillDraft): DistillRequest {
  return { experience: experienceOf(draft), message: "", highlights: [], mentionedIndexes: [], history: recentHistory(draft) };
}

/** The list indexes named by ChatPanel's mention ids, once each and in order; ids that name no highlight are dropped. */
export function mentionedIndexes(ids: string[], count: number): number[] {
  const indexes = ids.filter((id) => /^\d+$/.test(id)).map(Number).filter((n) => n < count);
  return [...new Set(indexes)].sort((a, b) => a - b);
}

/** A chat turn: the message plus the highlights as they are now (manual edits included). */
export function chatRequest(draft: DistillDraft, text: string, mentionedIds: string[]): DistillRequest {
  const highlights = draft.highlights.map(({ title, situation, task, action, result, quantify, resumeBullet, tags, skills }) => (
    { title, situation, task, action, result, quantify, resumeBullet, tags, skills }
  ));
  return {
    experience: experienceOf(draft), message: text, highlights,
    mentionedIndexes: mentionedIndexes(mentionedIds, highlights.length), history: recentHistory(draft),
  };
}

/** What a finished turn changes. `null`: RUN_FINISHED arrived without a result of the expected shape. */
export function distillOutcome(result: DistillResult | null, t: Translate): DistillOutcome {
  if (result?.status === "succeeded" && result.highlights) {
    return { highlights: result.highlights, message: result.reply || t("experience.distill.defaultReply"), toast: null };
  }
  const reason = t("run.result.failed", { reason: errorText(t, result?.error ?? errorInfo("DISTILL_RESULT_MISSING")) });
  return { highlights: null, message: `⚠️ ${reason}`, toast: reason };
}

export function withChatMessage<T extends Pick<DistillDraft, "chatHistory">>(draft: T, role: ChatMessage["role"], content: string): T {
  return { ...draft, chatHistory: [...draft.chatHistory, { role, content }] };
}

export function applyDistillOutcome<T extends DistillDraft>(draft: T, outcome: DistillOutcome): T {
  const next = withChatMessage(draft, "assistant", outcome.message);
  return outcome.highlights ? { ...next, highlights: outcome.highlights } : next;
}

/** The chat index the assistant reply of a turn started now gets: after the turn's own user message. */
export function replyIndex(draft: Pick<DistillDraft, "chatHistory">): number {
  return draft.chatHistory.length + 1;
}

/** The inline run activity's wording: the run has no tools, only the model's thoughts and its submission. */
export const EXTRACT_ACTIVITY: ActivityPhrases = { start: "experience.distill.extracting", tools: {} };
export const CHAT_ACTIVITY: ActivityPhrases = { start: THINKING_LINE, tools: {} };

/** The run-view reducer of /experience: RUN_FINISHED carries a DistillResult. */
export const reduceDistillRunView = createRunViewReducer(distillResultSchema);

export function streamDistill(body: DistillRequest, onEvent: (event: WireEvent) => void, opts?: StreamOptions): Promise<void> {
  return streamRun(ENDPOINT, body, onEvent, opts);
}
