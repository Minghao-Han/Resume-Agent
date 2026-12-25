// Shared request checks and SSE streaming of the endpoints that run the agent framework
// (POST /api/resume/generate, POST /api/experience/distill).
import { NextResponse } from "next/server";
import type { z } from "zod";
import {
  parseAgentFlags, parseLlmConfig, type AgentFlags, type EventSubscriber, type LlmConfig,
} from "@/lib/framework";
import { errorResponse, jsonContentTypeError } from "@/lib/apiError";
import type { WireEvent } from "@/lib/generationEvents";
import { localOnlyError } from "@/lib/localOnly";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { createSseChannel } from "./sse";

const INCOMPLETE_CONFIG = "模型配置不完整,请先到设置页面填写。";

export type CheckedRunRequest<T> =
  | { ok: true; body: T; config: LlmConfig; flags: AgentFlags }
  | { ok: false; response: Response };

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** The dotted paths of the offending fields; submitted values are never part of them. */
function issueFields(issues: readonly { path: readonly PropertyKey[] }[]): string[] {
  return [...new Set(issues.map((issue) => (issue.path.length > 0 ? issue.path.map(String).join(".") : "body")))];
}

/**
 * Local-only (403), JSON content type (415), body validation (400 with `errorFor(fields)` and the field
 * names only), then the model settings (400 with `{ error, missing }` when incomplete).
 */
export async function checkRunRequest<T>(
  request: Request,
  schema: z.ZodType<T>,
  settings: Pick<LlmSettingsStore, "source">,
  errorFor: (fields: string[]) => string,
): Promise<CheckedRunRequest<T>> {
  const notLocal = localOnlyError(request);
  if (notLocal) return { ok: false, response: notLocal };
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return { ok: false, response: contentTypeError };
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) {
    const fields = issueFields(parsed.error.issues);
    return { ok: false, response: NextResponse.json({ error: errorFor(fields), issues: fields }, { status: 400 }) };
  }

  let source: Record<string, string | undefined>;
  try {
    source = await settings.source();
  } catch (err) {
    return { ok: false, response: errorResponse(err) };
  }
  const llm = parseLlmConfig(source);
  if (!llm.ok) {
    return { ok: false, response: NextResponse.json({ error: INCOMPLETE_CONFIG, missing: llm.missing }, { status: 400 }) };
  }
  return { ok: true, body: parsed.data, config: llm.config, flags: parseAgentFlags(source) };
}

/**
 * Streams the run's events; the stream always ends with RUN_FINISHED: `run`'s result, or `failed(error)`
 * when it throws. `secret` (the API key) is scrubbed from every frame.
 */
export function streamRunResponse<R extends WireEvent["data"]>(opts: {
  secret: string;
  run: (subscriber: EventSubscriber) => Promise<R>;
  failed: (error: string) => R;
}): Response {
  const channel = createSseChannel<R>({ secret: opts.secret });
  const onError = (err: unknown): R => opts.failed(`运行出错:${err instanceof Error ? err.message : String(err)}`);
  // Not awaited: the response streams while the run goes on.
  void Promise.resolve()
    .then(() => opts.run(channel.subscriber))
    .catch(onError)
    .then((result) => channel.finish(result));
  return channel.response;
}
