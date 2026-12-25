// Turns framework events into the server-sent events the /generate and /experience pages read.
import type { AgentEvent, EventSubscriber } from "@/lib/framework";
import { UI_PREVIEW_CHARS, type GenerationResult, type WireEvent } from "@/lib/generationEvents";

/** Event data fields that can be large; the browser only gets a string preview of them. */
const PREVIEW_FIELDS: Partial<Record<AgentEvent["type"], string>> = {
  TOOL_INVOKED: "args",
  TOOL_OBSERVATION: "result",
  TASK_COMPLETED: "output",
};

function preview(value: unknown): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  } catch {
    text = String(value);
  }
  return text.length > UI_PREVIEW_CHARS ? `${text.slice(0, UI_PREVIEW_CHARS)}…` : text;
}

/** null for RUN_COMPLETED. Never mutates `event`: the same object goes to the JSONL log. */
export function toWireEvent(event: AgentEvent): WireEvent | null {
  if (event.type === "RUN_COMPLETED") return null;
  const data = { ...event.data };
  const field = PREVIEW_FIELDS[event.type];
  if (field !== undefined && field in data && data[field] !== undefined) data[field] = preview(data[field]);
  return {
    type: event.type, seq: event.seq, ts: event.ts,
    ...(event.taskIndex === undefined ? {} : { taskIndex: event.taskIndex }),
    data,
  };
}

export function encodeSse(event: WireEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** `R` is the RUN_FINISHED data of the endpoint (GenerationResult for /api/resume/generate). */
export type SseChannel<R extends WireEvent["data"] = GenerationResult> = {
  response: Response;
  subscriber: EventSubscriber;
  /** Sends RUN_FINISHED, then closes; safe to call after a disconnect, and only the first call counts. */
  finish(result: R): void;
};

/** Removes every occurrence of `secret`, raw or JSON-escaped, from a frame. */
function redactor(secret: string | undefined): (frame: string) => string {
  if (!secret) return (frame) => frame;
  const forms = [...new Set([secret, JSON.stringify(secret).slice(1, -1)])];
  return (frame) => forms.reduce((text, form) => text.split(form).join("***"), frame);
}

/** `secret` (the API key) is scrubbed from every frame as a last line of defence. */
export function createSseChannel<R extends WireEvent["data"] = GenerationResult>(
  options: { secret?: string } = {},
): SseChannel<R> {
  const encoder = new TextEncoder();
  const redact = redactor(options.secret);
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  let lastSeq = 0;

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      // The client went away: every later send is a no-op, the run itself goes on.
      closed = true;
    },
  });

  function send(event: WireEvent): void {
    if (closed || !controller) return;
    try {
      controller.enqueue(encoder.encode(redact(encodeSse(event))));
    } catch {
      closed = true;
    }
  }

  return {
    response: new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    }),
    subscriber: {
      name: "sse",
      handle(event) {
        lastSeq = Math.max(lastSeq, event.seq);
        const wire = toWireEvent(event);
        if (wire) send(wire);
      },
    },
    finish(result) {
      send({ type: "RUN_FINISHED", seq: lastSeq + 1, ts: new Date().toISOString(), data: result });
      if (closed) return;
      closed = true;
      try {
        controller?.close();
      } catch {
        // Already closed or errored by the client side.
      }
    },
  };
}
