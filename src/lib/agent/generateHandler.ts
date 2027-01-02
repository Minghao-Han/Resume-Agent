// Request handler of the resume generation endpoint: validates, then streams the run over SSE.
import { withTimeout } from "../withTimeout";
import { z } from "zod";
import type { AgentFlags, ChatMessage, EventSubscriber, LlmConfig } from "@/lib/framework";
import { errorCodeResponse, errorResponse } from "@/lib/apiError";
import type { ErrorInfo } from "@/lib/errors";
import type { GenerationResult } from "@/lib/generationEvents";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { interfaceLanguage } from "./interfaceLanguage";
import { runGeneration, runRefine, type WorkflowDeps } from "./resumeWorkflow";
import { checkRunRequest, streamRunResponse } from "./streamedRun";

/** The request may carry a long chat; the framework itself only sends the last HISTORY_LIMIT messages. */
const MAX_HISTORY = 200;

export type GenerateBody = {
  jdText: string; jdIsUrl: boolean; templateId: string;
  refine?: { currentTypstSource: string; message: string; history: ChatMessage[] };
};

const chatMessageSchema = z.object({ role: z.enum(["user", "assistant"]), content: z.string() });

export const generateBodySchema: z.ZodType<GenerateBody> = z.object({
  jdText: z.string().trim(),
  jdIsUrl: z.boolean().default(false),
  templateId: z.string().trim().min(1),
  refine: z.object({
    currentTypstSource: z.string().min(1),
    message: z.string().trim().min(1),
    history: z.array(chatMessageSchema).max(MAX_HISTORY).default([]),
  }).optional(),
}).superRefine((body, ctx) => {
  if (body.refine === undefined && body.jdText.length === 0) {
    ctx.addIssue({ code: "custom", path: ["jdText"], message: "jdText must not be empty" });
  }
});

export type GenerateDeps = {
  settings: Pick<LlmSettingsStore, "source">;
  templateExists(id: string): Promise<boolean>;
  startRun(args: { config: LlmConfig; flags: AgentFlags; subscribers: EventSubscriber[] }): WorkflowDeps;
};

function failedResult(error: ErrorInfo): GenerationResult {
  return {
    status: "failed", error, pageCount: null, fillRatio: null,
    usage: { durationMs: 0, inputTokens: 0, outputTokens: 0 }, tasks: [],
  };
}

export async function handleGenerate(request: Request, deps: GenerateDeps): Promise<Response> {
  const checked = await withTimeout(() => checkRunRequest(request, generateBodySchema, deps.settings,
    (fields) => (fields.includes("jdText") ? "JD_EMPTY" : "INVALID_REQUEST"))).catch((err: unknown) => ({ ok: false as const, response: errorResponse(err) }));
  if (!checked.ok) return checked.response;
  const { body, config, flags } = checked;
  try {
    if (!(await withTimeout(() => deps.templateExists(body.templateId)))) return errorCodeResponse("GENERATE_TEMPLATE_NOT_FOUND", 404);
  } catch (err) {
    return errorResponse(err);
  }

  const input = { jdText: body.jdText, jdIsUrl: body.jdIsUrl, templateId: body.templateId, language: interfaceLanguage(request) };
  return streamRunResponse<GenerationResult>({
    secret: config.apiKey,
    failed: failedResult,
    async run(subscriber) {
      const workflow = deps.startRun({ config, flags, subscribers: [subscriber] });
      if (body.refine === undefined) return runGeneration(input, workflow);
      const { currentTypstSource, message, history } = body.refine;
      return runRefine({ ...input, currentTypstSource, message }, history, workflow);
    },
  });
}
