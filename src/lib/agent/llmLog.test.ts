import { describe, expect, it, vi } from "vitest";
import type { LlmClient, LlmRequest, LlmResponse } from "@/lib/framework";
import { withLlmLog } from "./llmLog";

const request: LlmRequest = {
  tier: "strong",
  messages: [{ role: "system", content: "sys" }, { role: "user", content: "hello" }],
  tools: [{ name: "echo", description: "d", parameters: { type: "object" } }],
};
const response: LlmResponse = { text: "hi", toolCalls: [], inputTokens: 7, outputTokens: 3 };

function setup(inner: LlmClient) {
  const lines: { path: string; entry: Record<string, unknown> }[] = [];
  const append = vi.fn(async (path: string, line: string) => void lines.push({ path, entry: JSON.parse(line) }));
  return { lines, llm: withLlmLog(inner, "/logs/run.llm.jsonl", append) };
}

describe("withLlmLog", () => {
  it("returns the inner client's response unchanged", async () => {
    const { llm } = setup({ complete: async () => response });
    expect(await llm.complete(request)).toBe(response);
  });

  it("records the full request and the response of each call", async () => {
    const { llm, lines } = setup({ complete: async () => response });
    await llm.complete(request);
    expect(lines[0]).toMatchObject({
      path: "/logs/run.llm.jsonl",
      entry: { seq: 1, tier: "strong", messages: request.messages, tools: request.tools, response },
    });
  });

  it("numbers the calls in order", async () => {
    const { llm, lines } = setup({ complete: async () => response });
    await llm.complete(request);
    await llm.complete(request);
    expect(lines.map((l) => l.entry.seq)).toEqual([1, 2]);
  });

  it("records a failed call and rethrows its error", async () => {
    const { llm, lines } = setup({ complete: async () => { throw new Error("boom"); } });
    await expect(llm.complete(request)).rejects.toThrow("boom");
    expect(lines[0].entry).toMatchObject({ seq: 1, error: "boom" });
  });

  it("still returns the response when writing the log fails", async () => {
    const llm = withLlmLog({ complete: async () => response }, "/x", async () => { throw new Error("disk full"); });
    expect(await llm.complete(request)).toBe(response);
  });
});
