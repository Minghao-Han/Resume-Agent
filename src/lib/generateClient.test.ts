import { describe, it, expect, vi } from "vitest";
import { GenerateError, streamGeneration, streamRun } from "./generateClient";
import type { GenerationResult } from "./generationEvents";

const failedResult: GenerationResult = {
  status: "failed", error: { code: "PLANNING_TIMED_OUT" }, pageCount: null, fillRatio: null,
  usage: { durationMs: 1, inputTokens: 0, outputTokens: 0 }, tasks: [],
};

/** A streaming SSE response that pushes each chunk separately. */
function sse(chunks: (string | Uint8Array)[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

const started = 'event: RUN_STARTED\ndata: {"type":"RUN_STARTED","seq":1,"ts":"t","data":{"plan":"resume-generation"}}\n\n';
const finished = `event: RUN_FINISHED\ndata: ${JSON.stringify({ type: "RUN_FINISHED", seq: 2, ts: "t", data: failedResult })}\n\n`;
const request = { jdText: "x", jdIsUrl: false, templateId: "t1" };

describe("streamGeneration", () => {
  it("delivers every event in order", async () => {
    const seen: string[] = [];
    await streamGeneration(request, (e) => seen.push(e.type), { fetch: vi.fn().mockResolvedValue(sse([started, finished])) });
    expect(seen).toEqual(["RUN_STARTED", "RUN_FINISHED"]);
  });

  it("posts the body as JSON to the generate endpoint", async () => {
    const fetch = vi.fn().mockResolvedValue(sse([finished]));
    await streamGeneration(request, () => {}, { fetch });
    expect(fetch).toHaveBeenCalledWith("/api/resume/generate", expect.objectContaining({
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
    }));
  });

  it("skips frames that are not valid events", async () => {
    const seen: string[] = [];
    const garbage = "event: RUN_STARTED\ndata: not json\n\n";
    await streamGeneration(request, (e) => seen.push(e.type), { fetch: vi.fn().mockResolvedValue(sse([garbage, finished])) });
    expect(seen).toEqual(["RUN_FINISHED"]);
  });

  it("decodes a multi-byte character split across chunks", async () => {
    const thinking = 'event: AGENT_THINKING\ndata: {"type":"AGENT_THINKING","seq":1,"ts":"t","taskIndex":1,"data":{"text":"读取"}}\n\n';
    const bytes = new TextEncoder().encode(thinking);
    const cut = bytes.indexOf(0xe8) + 1; // inside the first byte sequence of "读"
    const texts: unknown[] = [];
    await streamGeneration(request, (e) => texts.push(e.data.text), {
      fetch: vi.fn().mockResolvedValue(sse([bytes.slice(0, cut), bytes.slice(cut), finished])),
    });
    expect(texts[0]).toBe("读取");
  });

  it("rejects with the missing settings on a 400", async () => {
    const res = Response.json({ error: { code: "LLM_CONFIG_INCOMPLETE" }, message: "x", missing: ["LLM_API_KEY"] }, { status: 400 });
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(res) })).rejects.toMatchObject({
      status: 400, missing: ["LLM_API_KEY"], info: { code: "LLM_CONFIG_INCOMPLETE" },
    });
  });

  it("rejects with the server's error code", async () => {
    const res = Response.json({ error: { code: "GENERATE_TEMPLATE_NOT_FOUND" }, message: "x" }, { status: 404 });
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(res) })).rejects.toMatchObject({
      status: 404, info: { code: "GENERATE_TEMPLATE_NOT_FOUND" }, message: "This template no longer exists.",
    });
  });

  it("falls back to the status code when the error body carries no known code", async () => {
    const res = Response.json({ error: "some sentence" }, { status: 403 });
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(res) })).rejects.toMatchObject({
      status: 403, info: { code: "REQUEST_FAILED", params: { status: 403 } },
    });
  });

  it("rejects with NETWORK_ERROR when the server cannot be reached", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(streamGeneration(request, () => {}, { fetch })).rejects.toMatchObject({ status: 0, info: { code: "NETWORK_ERROR" } });
  });

  it("falls back to the status code when the error body is not JSON", async () => {
    const res = new Response("oops", { status: 500 });
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(res) })).rejects.toMatchObject(
      { info: { code: "REQUEST_FAILED", params: { status: 500 } } },
    );
  });

  it("treats a 2xx response that is not an event stream as an error", async () => {
    const res = Response.json({ ok: true });
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(res) })).rejects.toBeInstanceOf(
      GenerateError,
    );
  });

  // Review Focus 5
  it("rejects when the stream ends without RUN_FINISHED", async () => {
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(sse([started])) })).rejects.toMatchObject({ info: { code: "STREAM_CONNECTION_LOST" } });
  });

  it("rejects with the connection error when reading the stream fails", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(started));
        controller.error(new TypeError("network error"));
      },
    });
    const res = new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    await expect(streamGeneration(request, () => {}, { fetch: vi.fn().mockResolvedValue(res) })).rejects.toMatchObject(
      { status: 0, info: { code: "STREAM_CONNECTION_LOST" } },
    );
  });

  it("passes an abort through unchanged", async () => {
    const controller = new AbortController();
    controller.abort();
    const abortError = new DOMException("aborted", "AbortError");
    const fetch = vi.fn().mockRejectedValue(abortError);
    await expect(streamGeneration(request, () => {}, { fetch, signal: controller.signal })).rejects.toBe(abortError);
  });
});

describe("streamRun", () => {
  it("posts the body as JSON to the given endpoint", async () => {
    const fetch = vi.fn().mockResolvedValue(sse([finished]));
    await streamRun("/api/experience/distill", { message: "hi" }, () => {}, { fetch });
    expect(fetch).toHaveBeenCalledWith("/api/experience/distill", expect.objectContaining({ method: "POST", body: '{"message":"hi"}' }));
  });
});
