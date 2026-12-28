// Shared request checks and SSE streaming of the endpoints that run the agent framework
// (POST /api/resume/generate, POST /api/experience/distill).
import type { z } from "zod";
import {
  parseAgentFlags, parseLlmConfig, type AgentFlags, type EventSubscriber, type LlmConfig,
} from "@/lib/framework";
import { errorCodeResponse, errorResponse, jsonContentTypeError } from "@/lib/apiError";
import { AppError, errorDetail, errorInfo, type ErrorCode, type ErrorInfo } from "@/lib/errors";
import type { WireEvent } from "@/lib/generationEvents";
import { localOnlyError } from "@/lib/localOnly";
import type { LlmSettingsStore } from "@/lib/settings/llmSettings";
import { createSseChannel } from "./sse";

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
 * Local-only (403), JSON content type (415), body validation (400 with the code `errorFor(fields)` and the
 * field names only, as `issues`), then the model settings (400 LLM_CONFIG_INCOMPLETE with `missing` when incomplete).
 */
export async function checkRunRequest<T>(
  request: Request,
  schema: z.ZodType<T>,
  settings: Pick<LlmSettingsStore, "source">,
  errorFor: (fields: string[]) => ErrorCode,
): Promise<CheckedRunRequest<T>> {
  const notLocal = localOnlyError(request);
  if (notLocal) return { ok: false, response: notLocal };
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return { ok: false, response: contentTypeError };
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) {
    const fields = issueFields(parsed.error.issues);
    return { ok: false, response: errorCodeResponse(errorFor(fields), 400, undefined, { issues: fields }) };
  }

  let source: Record<string, string | undefined>;
  try {
    source = await settings.source();
  } catch (err) {
    return { ok: false, response: errorResponse(err) };
  }
  const llm = parseLlmConfig(source);
  if (!llm.ok) {
    return { ok: false, response: errorCodeResponse("LLM_CONFIG_INCOMPLETE", 400, undefined, { missing: llm.missing }) };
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
  failed: (error: ErrorInfo) => R;
}): Response {
  const channel = createSseChannel<R>({ secret: opts.secret });
  // A coded error keeps its code as the cause; anything else travels as technical detail.
  const onError = (err: unknown): R => opts.failed(err instanceof AppError
    ? errorInfo("RUN_CRASHED", { detail: "" }, [err.info])
    : errorInfo("RUN_CRASHED", { detail: errorDetail(err) }));
  // Not awaited: the response streams while the run goes on.
  void Promise.resolve()
    .then(() => opts.run(channel.subscriber))
    .catch(onError)
    .then((result) => channel.finish(result));
  return channel.response;
}
