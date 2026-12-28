// Request handlers of the assistant drawer: POST /api/assistant (streams the run over SSE) and the @-mention list.
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AgentFlags, ChatMessage, EventSubscriber, LlmConfig } from "@/lib/framework";
import type { AssistantResult } from "@/lib/assistantResult";
import { errorResponse } from "@/lib/apiError";
import type { ErrorInfo } from "@/lib/errors";
import { localOnlyError } from "@/lib/localOnly";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { runAssistant, type AssistantDeps } from "./assistantWorkflow";
import { interfaceLanguage } from "./interfaceLanguage";
import { SKILL_NAME_PATTERN } from "./skillCatalog";
import { checkRunRequest, streamRunResponse } from "./streamedRun";

const MAX_MESSAGE = 20_000;
/** The drawer sends the last 20 messages (the framework's HISTORY_LIMIT); a little slack, still bounded. */
const MAX_HISTORY = 50;
const MAX_HISTORY_TEXT = 20_000;
const MAX_MENTIONS = 20;

const chatMessageSchema = z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(MAX_HISTORY_TEXT) });

export const assistantBodySchema = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE),
  mentionedSkills: z.array(z.string().regex(SKILL_NAME_PATTERN)).max(MAX_MENTIONS).default([]),
  history: z.array(chatMessageSchema).max(MAX_HISTORY).default([]),
});

export type AssistantHandlerDeps = {
  settings: Pick<LlmSettingsStore, "source">;
  startRun(args: { config: LlmConfig; flags: AgentFlags; subscribers: EventSubscriber[] }): AssistantDeps;
};

function failedResult(error: ErrorInfo): AssistantResult {
  return { status: "failed", error, usage: { durationMs: 0, inputTokens: 0, outputTokens: 0 }, tasks: [] };
}

export async function handleAssistant(request: Request, deps: AssistantHandlerDeps): Promise<Response> {
  const checked = await checkRunRequest(request, assistantBodySchema, deps.settings, () => "INVALID_REQUEST");
  if (!checked.ok) return checked.response;
  const { body, config, flags } = checked;
  const history: ChatMessage[] = body.history;
  const input = { message: body.message, mentionedSkills: [...new Set(body.mentionedSkills)], language: interfaceLanguage(request) };
  return streamRunResponse<AssistantResult>({
    secret: config.apiKey,
    failed: failedResult,
    run: async (subscriber) => runAssistant(input, history, deps.startRun({ config, flags, subscribers: [subscriber] })),
  });
}

export type MentionablesDeps = { skillNames(): Promise<string[]> };

/** GET /api/assistant/mentionables: every skill the drawer can @-mention. */
export async function handleMentionables(request: Request, deps: MentionablesDeps): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  try {
    return NextResponse.json((await deps.skillNames()).map((name) => ({ id: name, label: name })));
  } catch (err) {
    return errorResponse(err);
  }
}
