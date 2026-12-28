import { describe, it, expect } from "vitest";
import type { AgentEvent } from "@/lib/framework";
import { wireEventSchema, type GenerationResult, type WireEvent } from "@/lib/generationEvents";
import { createSseChannel, encodeSse, toWireEvent } from "./sse";

const event = (type: AgentEvent["type"], data: Record<string, unknown>, taskIndex?: number): AgentEvent =>
  ({ type, runId: "r1", seq: 7, ts: "2026-12-24T00:00:00.000Z", data, ...(taskIndex === undefined ? {} : { taskIndex }) });
const long = "x".repeat(2000);
const failedResult: GenerationResult = {
  status: "failed", error: { code: "RUN_CRASHED", params: { detail: "boom" } }, pageCount: null, fillRatio: null,
  usage: { durationMs: 0, inputTokens: 0, outputTokens: 0 }, tasks: [],
};

async function readFrames(response: Response): Promise<WireEvent[]> {
  const text = await response.text();
  return text.split("\n\n").filter((frame) => frame.length > 0).map((frame) => {
    const data = frame.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
    return wireEventSchema.parse(JSON.parse(data));
  });
}

describe("toWireEvent", () => {
  it("previews a tool result at 500 characters", () => {
    const wire = toWireEvent(event("TOOL_OBSERVATION", { tool: "get_highlights", isError: false, result: { text: long } }, 4));
    expect(String(wire?.data.result).length).toBeLessThanOrEqual(501);
  });

  it("previews tool arguments and a completed task's output", () => {
    expect(String(toWireEvent(event("TOOL_INVOKED", { tool: "compile_document", args: { source: long } }, 5))?.data.args).length)
      .toBeLessThanOrEqual(501);
    expect(String(toWireEvent(event("TASK_COMPLETED", { status: "succeeded", output: { typstSource: long } }, 5))?.data.output).length)
      .toBeLessThanOrEqual(501);
  });

  it("keeps a short string value as it is", () => {
    expect(toWireEvent(event("TOOL_OBSERVATION", { tool: "t", isError: false, result: "ok" }, 1))?.data.result).toBe("ok");
  });

  it("leaves the original event untouched", () => {
    const original = event("TASK_COMPLETED", { status: "succeeded", output: { typstSource: long } }, 5);
    const before = structuredClone(original);
    toWireEvent(original);
    expect(original).toEqual(before);
  });

  it("drops the run id", () => {
    expect(toWireEvent(event("AGENT_THINKING", { text: "hi" }, 1))).not.toHaveProperty("runId");
  });

  it("does not forward RUN_COMPLETED", () => {
    expect(toWireEvent(event("RUN_COMPLETED", { status: "succeeded", output: { typstSource: long } }))).toBeNull();
  });
});

describe("encodeSse", () => {
  it("encodes one SSE frame per event", () => {
    expect(encodeSse({ type: "AGENT_THINKING", seq: 3, ts: "t", taskIndex: 1, data: { text: "a\nb" } })).toBe(
      'event: AGENT_THINKING\ndata: {"type":"AGENT_THINKING","seq":3,"ts":"t","taskIndex":1,"data":{"text":"a\\nb"}}\n\n',
    );
  });
});

describe("createSseChannel", () => {
  it("streams forwarded events and ends with RUN_FINISHED after the highest seq", async () => {
    const channel = createSseChannel();
    expect(channel.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    channel.subscriber.handle(event("AGENT_THINKING", { text: "a" }, 1));
    channel.subscriber.handle(event("RUN_COMPLETED", { status: "failed" }));
    channel.finish(failedResult);
    const frames = await readFrames(channel.response);
    expect(frames.map((f) => [f.type, f.seq])).toEqual([["AGENT_THINKING", 7], ["RUN_FINISHED", 8]]);
    expect(frames[1].data).toEqual(failedResult);
  });

  it("removes a secret from every frame", async () => {
    const channel = createSseChannel({ secret: "sk-secret" });
    channel.subscriber.handle(event("TOOL_OBSERVATION", { tool: "t", isError: true, result: "bad key sk-secret" }, 1));
    channel.finish({ ...failedResult, error: { code: "RUN_CRASHED", params: { detail: "sk-secret" } } });
    expect(await channel.response.text()).not.toContain("sk-secret");
  });

  // Review Focus 3
  it("turns sends into no-ops after the client disconnects", async () => {
    const channel = createSseChannel();
    await channel.response.body!.cancel();
    expect(() => channel.subscriber.handle(event("AGENT_THINKING", { text: "late" }, 1))).not.toThrow();
    expect(() => channel.finish(failedResult)).not.toThrow();
  });

  it("ignores a second finish", async () => {
    const channel = createSseChannel();
    channel.finish(failedResult);
    expect(() => channel.finish(failedResult)).not.toThrow();
    expect((await readFrames(channel.response)).length).toBe(1);
  });
});
