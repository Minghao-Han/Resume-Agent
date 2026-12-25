// Request handler of the /experience highlight extraction endpoint: validates, then streams the run over SSE.
import { z } from "zod";
import type { AgentFlags, ChatMessage, EventSubscriber, LlmConfig } from "@/lib/framework";
import type { DistillResult } from "@/lib/distillResult";
import { highlightSchema } from "@/lib/experienceApi";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { runDistill, type DistillDeps, type DistillInput } from "./distillWorkflow";
import { checkRunRequest, streamRunResponse } from "./streamedRun";

/** The request may carry a long chat; the framework itself only sends the last HISTORY_LIMIT messages. */
const MAX_HISTORY = 200;
const MAX_MESSAGE = 20_000;
const MAX_RAW_INPUT = 50_000;
/** A past extraction turn's user message holds the whole raw text plus a short header. */
const MAX_HISTORY_TEXT = 60_000;
const MAX_HIGHLIGHTS = 50;
const MAX_HEADER = 500;
const INVALID_BODY = "请求内容不合法。";
const EMPTY_RAW_INPUT = "经历原文为空,请先粘贴经历描述。";
const RAW_INPUT_PATH = "experience.rawInput";

const chatMessageSchema = z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(MAX_HISTORY_TEXT) });

export const distillBodySchema = z.object({
  experience: z.object({
    type: z.enum(["intern", "project"]),
    title: z.string().max(MAX_HEADER),
    org: z.string().max(MAX_HEADER),
    rawInput: z.string().max(MAX_RAW_INPUT),
  }),
  /** Empty for the first extraction ("提取 Highlights"); the chat message otherwise. */
  message: z.string().trim().max(MAX_MESSAGE).default(""),
  highlights: z.array(highlightSchema).max(MAX_HIGHLIGHTS).default([]),
  mentionedIndexes: z.array(z.number().int().nonnegative()).max(MAX_HIGHLIGHTS).default([]),
  history: z.array(chatMessageSchema).max(MAX_HISTORY).default([]),
}).superRefine((body, ctx) => {
  if (body.message === "" && body.experience.rawInput.trim() === "") {
    ctx.addIssue({ code: "custom", path: RAW_INPUT_PATH.split("."), message: EMPTY_RAW_INPUT });
  }
  if (body.mentionedIndexes.some((index) => index >= body.highlights.length)) {
    ctx.addIssue({ code: "custom", path: ["mentionedIndexes"], message: INVALID_BODY });
  }
});

export type DistillBody = z.infer<typeof distillBodySchema>;

export type DistillHandlerDeps = {
  settings: Pick<LlmSettingsStore, "source">;
  startRun(args: { config: LlmConfig; flags: AgentFlags; subscribers: EventSubscriber[] }): DistillDeps;
};

function toDistillInput(body: DistillBody): DistillInput {
  return {
    experience: body.experience,
    message: body.message,
    currentHighlights: body.highlights.map(({ title, situation, task, action, result, quantify, resumeBullet, tags, skills }, index) => (
      { index, title, situation, task, action, result, quantify, resumeBullet, tags, skills }
    )),
    mentionedIndexes: body.mentionedIndexes,
  };
}

function failedResult(error: string): DistillResult {
  return { status: "failed", error, usage: { durationMs: 0, inputTokens: 0, outputTokens: 0 }, tasks: [] };
}

export async function handleDistill(request: Request, deps: DistillHandlerDeps): Promise<Response> {
  const checked = await checkRunRequest(request, distillBodySchema, deps.settings,
    (fields) => (fields.includes(RAW_INPUT_PATH) ? EMPTY_RAW_INPUT : INVALID_BODY));
  if (!checked.ok) return checked.response;
  const { body, config, flags } = checked;
  const history: ChatMessage[] = body.history;
  return streamRunResponse<DistillResult>({
    secret: config.apiKey,
    failed: failedResult,
    run: async (subscriber) => runDistill(toDistillInput(body), history, deps.startRun({ config, flags, subscribers: [subscriber] })),
  });
}
