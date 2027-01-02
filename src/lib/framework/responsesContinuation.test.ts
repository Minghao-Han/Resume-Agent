import { afterEach, expect, it, vi } from "vitest";
import type { LlmConfig } from "./config";
import { assistantMessage, type LlmMessage } from "./llm";
import { createLlmClient } from "./llmFactory";

const { create, close } = vi.hoisted(() => ({ create: vi.fn(), close: vi.fn() }));
vi.mock("./responsesSocket", () => ({ openResponsesSocket: () => ({ create, close }) }));

const config: LlmConfig = {
  apiKey: "test-key",
  apiFormat: "responses",
  models: { fast: "luna", standard: "sol", strong: "astra" },
};
const messages: LlmMessage[] = [
  { role: "system", content: "System instructions" },
  { role: "user", content: "Private initial context" },
];
const tool = { name: "compile", description: "Compile a draft", parameters: { type: "object" } };
const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "compile", arguments: '{"source":"original draft"}' };

function providerReply(id: string, output: unknown[]) {
  return { id, status: "completed", output, usage: { input_tokens: 7, output_tokens: 3 } };
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("sends system instructions and initial context once, then sends the tool result by response ID", async () => {
  create.mockResolvedValueOnce(providerReply("resp_1", [call])).mockResolvedValueOnce(providerReply("resp_2", []));
  const session = createLlmClient(config).openSession!();
  const request = { tier: "strong" as const, messages, tools: [tool] };
  try {
    const first = await session.client.complete(request);
    await session.client.complete({
      ...request, messages: [...messages, assistantMessage(first), { role: "tool", toolCallId: "call_1", content: "One page" }],
    });

    const [initial, next] = create.mock.calls.map(([body]) => body);
    expect(initial).toMatchObject({ store: false, input: [{ role: "developer", content: "System instructions" }, messages[1]] });
    expect(next).toMatchObject({
      previous_response_id: "resp_1",
      store: false,
      input: [{ type: "function_call_output", call_id: "call_1", output: "One page" }],
    });
    expect(JSON.stringify(next)).not.toMatch(/System instructions|Private initial context|original draft/);
  } finally {
    session.close();
  }
  expect(close).toHaveBeenCalledOnce();
});

it("recovers a failed socket continuation by replaying the original call and tool result over HTTP", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(providerReply("resp_http", [])));
  vi.stubGlobal("fetch", fetch);
  create.mockResolvedValueOnce(providerReply("resp_1", [call])).mockRejectedValueOnce(new Error("previous_response_not_found"));
  const session = createLlmClient(config).openSession!();
  const request = { tier: "strong" as const, messages, tools: [tool] };
  try {
    const first = await session.client.complete(request);
    await session.client.complete({
      ...request, messages: [...messages, assistantMessage(first), { role: "tool", toolCallId: "call_1", content: "One page" }],
    });
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ store: false, input: [
      ...messages, call, { type: "function_call_output", call_id: "call_1", output: "One page" },
    ] });
    expect(body).not.toHaveProperty("previous_response_id");
  } finally {
    session.close();
  }
});
