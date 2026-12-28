// Browser client of the streamed agent runs (POST /api/resume/generate, POST /api/experience/distill):
// sends the request and delivers the validated SSE events.
import { z } from "zod";
import { englishErrorText, errorInfo, errorInfoSchema, type ErrorInfo } from "./errors";
import { wireEventSchema, type WireEvent } from "./generationEvents";
import { createSseParser } from "./sseClient";

const ENDPOINT = "/api/resume/generate";

/** A streamed run that could not start or broke off. `info` is the error to show; `message` is its English text. */
export class GenerateError extends Error {
  readonly info: ErrorInfo;
  status: number;
  /** The names of the missing model settings, when the server refused the run for that. */
  missing: string[];

  /** `status` is 0 when no HTTP error response was involved (e.g. the stream broke off). */
  constructor(info: ErrorInfo, status = 0, missing: string[] = []) {
    super(englishErrorText(info));
    this.name = "GenerateError";
    this.info = info;
    this.status = status;
    this.missing = missing;
  }
}

export type GenerateRequest = {
  jdText: string; jdIsUrl: boolean; templateId: string;
  refine?: { currentTypstSource: string; message: string; history: { role: "user" | "assistant"; content: string }[] };
};

const errorBodySchema = z.object({ error: errorInfoSchema, missing: z.array(z.string()).optional() });

function isAbort(err: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (err instanceof Error && err.name === "AbortError");
}

async function errorFromResponse(res: Response): Promise<GenerateError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const parsed = errorBodySchema.safeParse(body);
  if (!parsed.success) return new GenerateError(errorInfo("REQUEST_FAILED", { status: res.status }), res.status);
  return new GenerateError(parsed.data.error, res.status, parsed.data.missing ?? []);
}

function parseEvent(data: string): WireEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const parsed = wireEventSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export type StreamOptions = { fetch?: typeof fetch; signal?: AbortSignal };

/** POSTs `body` as JSON to a streamed-run `endpoint`. Resolves after RUN_FINISHED was delivered. Rejects with
 *  GenerateError on an error response, or when the stream ends without RUN_FINISHED. An abort rejects with the
 *  abort error itself. */
export async function streamRun(
  endpoint: string, body: unknown, onEvent: (event: WireEvent) => void, opts?: StreamOptions,
): Promise<void> {
  const doFetch = opts?.fetch ?? fetch;
  const signal = opts?.signal;
  let res: Response;
  try {
    res = await doFetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
  } catch (err) {
    if (isAbort(err, signal)) throw err;
    throw new GenerateError(errorInfo("NETWORK_ERROR"));
  }

  const contentType = res.headers.get("Content-Type") ?? "";
  if (!res.ok || !contentType.includes("text/event-stream") || !res.body) throw await errorFromResponse(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (isAbort(err, signal)) throw err;
        throw new GenerateError(errorInfo("STREAM_CONNECTION_LOST"));
      }
      const text = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      for (const frame of parser.feed(text)) {
        const event = parseEvent(frame.data);
        if (!event) continue;
        onEvent(event);
        if (event.type === "RUN_FINISHED") return;
      }
      if (chunk.done) throw new GenerateError(errorInfo("STREAM_CONNECTION_LOST"));
    }
  } finally {
    // Stops reading once RUN_FINISHED arrived (or on error); a stream that is already closed ignores this.
    reader.cancel().catch(() => {});
  }
}

export function streamGeneration(body: GenerateRequest, onEvent: (event: WireEvent) => void, opts?: StreamOptions): Promise<void> {
  return streamRun(ENDPOINT, body, onEvent, opts);
}
