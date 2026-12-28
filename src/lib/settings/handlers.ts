import { NextResponse } from "next/server";
import { z } from "zod";
import { parseLlmConfig, type LlmClient, type LlmConfig } from "@/lib/framework";
import { errorCodeResponse, errorInfoResponse, errorResponse, jsonContentTypeError } from "@/lib/apiError";
import { AppError, toErrorInfo } from "@/lib/errors";
import { localOnlyError } from "@/lib/localOnly";
import { llmSettingsInputSchema, maskErrorInfo, testConnection, type LlmSettingsStore } from "./llmSettings";

type Store = Pick<LlmSettingsStore, "view" | "save" | "source">;

// The connection test always uses the saved configuration, so its body carries nothing.
const testBodySchema = z.object({}).strict();

/** Reads the JSON body; undefined when it does not parse (the caller's schema then rejects it). */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** Names the offending fields only: the submitted values (possibly the key) are never echoed. */
export function invalidBody(issues: readonly { path: readonly PropertyKey[] }[]): Response {
  const fields = [...new Set(issues.map((issue) => (issue.path.length > 0 ? issue.path.map(String).join(".") : "body")))];
  return errorCodeResponse("INVALID_REQUEST", 400, undefined, { issues: fields });
}

export function maskedErrorResponse(err: unknown, secret: string): Response {
  if (secret === "" || !(err instanceof Error)) return errorResponse(err);
  return errorInfoResponse(maskErrorInfo(toErrorInfo(err), secret), err instanceof AppError ? err.status : 500);
}

export async function handleGetLlmSettings(request: Request, store: Store): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  try {
    return NextResponse.json(await store.view());
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handlePutLlmSettings(request: Request, store: Store): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return contentTypeError;
  const parsed = llmSettingsInputSchema.safeParse(await readJson(request));
  if (!parsed.success) return invalidBody(parsed.error.issues);
  try {
    // Pointing the stored key at a different server needs the key typed again, so a request that
    // slipped past the local-only check still cannot send the saved key elsewhere.
    const saved = await store.view();
    if (saved.apiKeySet && parsed.data.apiKey === "" && parsed.data.baseUrl !== saved.baseUrl) {
      return invalidBody([{ path: ["apiKey"] }]);
    }
    return NextResponse.json(await store.save(parsed.data));
  } catch (err) {
    return maskedErrorResponse(err, parsed.data.apiKey);
  }
}

export async function handleTestLlm(
  request: Request,
  store: Store,
  makeClient: (config: LlmConfig) => LlmClient,
): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return contentTypeError;
  const parsed = testBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return invalidBody(parsed.error.issues);
  try {
    const config = parseLlmConfig(await store.source());
    if (!config.ok) {
      return errorCodeResponse("LLM_SETTINGS_INCOMPLETE", 400, undefined, { missing: config.missing });
    }
    // testConnection reports every failure per tier with the key masked; it does not throw.
    return NextResponse.json(await testConnection(config.config, { makeClient }));
  } catch (err) {
    return errorResponse(err);
  }
}
