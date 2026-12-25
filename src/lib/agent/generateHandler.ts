// Request handler of the resume generation endpoint: validates, then streams the run over SSE.
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  parseAgentFlags, parseLlmConfig,
  type AgentFlags, type ChatMessage, type EventSubscriber, type LlmConfig,
} from "@/lib/framework";
import { errorResponse, jsonContentTypeError } from "@/lib/apiError";
import { localOnlyError } from "@/lib/localOnly";
import type { GenerationResult } from "@/lib/generationEvents";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { runGeneration, runRefine, type WorkflowDeps } from "./resumeWorkflow";
import { createSseChannel } from "./sse";

/** The request may carry a long chat; the framework itself only sends the last HISTORY_LIMIT messages. */
const MAX_HISTORY = 200;
const INVALID_BODY = "请求内容不合法。";
const EMPTY_JD = "JD 内容为空,请粘贴 JD 文本或链接。";
const INCOMPLETE_CONFIG = "模型配置不完整,请先到设置页面填写。";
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

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** Names the offending fields only: submitted values are never echoed. */
function invalidBody(issues: readonly { path: readonly PropertyKey[] }[]): Response {
  const fields = [...new Set(issues.map((issue) => (issue.path.length > 0 ? issue.path.map(String).join(".") : "body")))];
  const error = fields.includes("jdText") ? EMPTY_JD : INVALID_BODY;
  return NextResponse.json({ error, issues: fields }, { status: 400 });
}

function failedResult(err: unknown): GenerationResult {
  const message = err instanceof Error ? err.message : String(err);
  return {
    status: "failed", error: `运行出错:${message}`, pageCount: null, fillRatio: null,
    usage: { durationMs: 0, inputTokens: 0, outputTokens: 0 }, tasks: [],
  };
}

export async function handleGenerate(request: Request, deps: GenerateDeps): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return contentTypeError;
  const parsed = generateBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return invalidBody(parsed.error.issues);
  const body = parsed.data;

  let source: Record<string, string | undefined>;
  try {
    source = await deps.settings.source();
  } catch (err) {
    return errorResponse(err);
  }
  const llm = parseLlmConfig(source);
  if (!llm.ok) return NextResponse.json({ error: INCOMPLETE_CONFIG, missing: llm.missing }, { status: 400 });
  try {
    if (!(await deps.templateExists(body.templateId))) return NextResponse.json({ error: NO_TEMPLATE }, { status: 404 });
  } catch (err) {
    return errorResponse(err);
  }

  const channel = createSseChannel({ secret: llm.config.apiKey });
  const input = { jdText: body.jdText, jdIsUrl: body.jdIsUrl, templateId: body.templateId };
  const run = async (): Promise<GenerationResult> => {
    const workflow = deps.startRun({ config: llm.config, flags: parseAgentFlags(source), subscribers: [channel.subscriber] });
    if (body.refine === undefined) return runGeneration(input, workflow);
    const { currentTypstSource, message, history } = body.refine;
    return runRefine({ ...input, currentTypstSource, message }, history, workflow);
  };
  // Not awaited: the response streams while the run goes on, and the stream always ends with RUN_FINISHED.
  void run().catch(failedResult).then((result) => channel.finish(result));
  return channel.response;
}
