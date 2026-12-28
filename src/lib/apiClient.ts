import { englishErrorText, errorInfo, errorInfoSchema, type ErrorInfo } from "@/lib/errors";

/**
 * A failed API call. `info` is the error code to show in the interface language
 * (see `caughtErrorText` in components/I18nProvider); `message` is the English text, for logs.
 */
export class ApiError extends Error {
  readonly info: ErrorInfo;
  readonly status: number;
  /** The parsed response body, for callers that read extra fields the server put next to the error. */
  readonly body: unknown;

  constructor(info: ErrorInfo, status: number, body?: unknown) {
    super(englishErrorText(info));
    this.name = "ApiError";
    this.info = info;
    this.status = status;
    this.body = body;
  }
}

/**
 * Parses a fetch Response as JSON, raising an ApiError instead of
 * throwing a cryptic "Unexpected end of JSON input" when the server
 * returned an error with an empty/non-JSON body (e.g. an unhandled
 * exception, a rate limit, a proxy timeout).
 */
export async function parseJsonResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    throw new ApiError(errorInfo("INVALID_SERVER_RESPONSE", { status: res.status }), res.status);
  }
  if (!res.ok) {
    const parsed = errorInfoSchema.safeParse((data as { error?: unknown } | undefined)?.error);
    throw new ApiError(parsed.success ? parsed.data : errorInfo("REQUEST_FAILED", { status: res.status }), res.status, data);
  }
  return data as T;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  return parseJsonResponse<T>(res);
}

export function apiGet<T>(path: string): Promise<T> {
  return request<T>(path);
}

export function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function apiPut<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function apiDelete<T = { ok: true }>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}

/** For non-JSON payloads, e.g. uploading a compiled PDF's raw bytes. */
export function apiPutBinary<T>(path: string, body: BodyInit, contentType: string): Promise<T> {
  return request<T>(path, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body,
  });
}
