// Request handler of the resume generation endpoint: validates, then streams the run over SSE.
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AgentFlags, ChatMessage, EventSubscriber, LlmConfig } from "@/lib/framework";
import { errorResponse } from "@/lib/apiError";
import type { GenerationResult } from "@/lib/generationEvents";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { runGeneration, runRefine, type WorkflowDeps } from "./resumeWorkflow";
import { checkRunRequest, streamRunResponse } from "./streamedRun";

/** The request may carry a long chat; the framework itself only sends the last HISTORY_LIMIT messages. */
const MAX_HISTORY = 200;
const INVALID_BODY = "请求内容不合法。";
const EMPTY_JD = "JD 内容为空,请粘贴 JD 文本或链接。";
const NO_TEMPLATE = "模板不存在。";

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
    ctx.addIssue({ code: "custom", path: ["jdText"], message: EMPTY_JD });
  }
});

export type GenerateDeps = {
  settings: Pick<LlmSettingsStore, "source">;
  templateExists(id: string): Promise<boolean>;
  startRun(args: { config: LlmConfig; flags: AgentFlags; subscribers: EventSubscriber[] }): WorkflowDeps;
};

function failedResult(error: string): GenerationResult {
  return {
    status: "failed", error, pageCount: null, fillRatio: null,
    usage: { durationMs: 0, inputTokens: 0, outputTokens: 0 }, tasks: [],
  };
}

export async function handleGenerate(request: Request, deps: GenerateDeps): Promise<Response> {
  const checked = await checkRunRequest(request, generateBodySchema, deps.settings,
    (fields) => (fields.includes("jdText") ? EMPTY_JD : INVALID_BODY));
  if (!checked.ok) return checked.response;
  const { body, config, flags } = checked;
  try {
    if (!(await deps.templateExists(body.templateId))) return NextResponse.json({ error: NO_TEMPLATE }, { status: 404 });
  } catch (err) {
    return errorResponse(err);
  }

  const input = { jdText: body.jdText, jdIsUrl: body.jdIsUrl, templateId: body.templateId };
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
