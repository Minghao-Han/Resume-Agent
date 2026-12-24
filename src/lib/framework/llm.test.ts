import { describe, it, expect, vi } from "vitest";
import { OpenAiLlmClient } from "./llm";

const config = { apiKey: "k", models: { fast: "m-fast", standard: "m-std", strong: "m-strong" } };
const reply = (message: Record<string, unknown>) => ({
  choices: [{ message }],
  usage: { prompt_tokens: 7, completion_tokens: 3 },
});
const fakeApi = (response: unknown) => {
  const create = vi.fn().mockResolvedValue(response);
  return { create, api: { chat: { completions: { create } } } };
};

describe("OpenAiLlmClient", () => {
  it("sends the model for the requested tier and the tools as functions", async () => {
    const { create, api } = fakeApi(reply({ content: "hi" }));
    await new OpenAiLlmClient(config, api).complete({
      tier: "fast",
      messages: [{ role: "user", content: "q" }],
      tools: [{ name: "echo", description: "d", parameters: { type: "object" } }],
    });
    expect(create.mock.calls[0][0]).toMatchObject({
      model: "m-fast",
      tools: [{ type: "function", function: { name: "echo", description: "d", parameters: { type: "object" } } }],
    });
  });

  it("returns text, parsed tool calls and token usage", async () => {
    const { api } = fakeApi(
      reply({
        content: "thinking",
        tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: '{"text":"a"}' } }],
      }),
    );
    const response = await new OpenAiLlmClient(config, api).complete({ tier: "fast", messages: [], tools: [] });
    expect(response).toEqual({
      text: "thinking",
      toolCalls: [{ id: "c1", name: "echo", args: { text: "a" } }],
      inputTokens: 7,
      outputTokens: 3,
    });
  });

  it("flags tool-call arguments that are not valid JSON instead of throwing", async () => {
    const { api } = fakeApi(
      reply({
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: "{oops" } }],
      }),
    );
    const response = await new OpenAiLlmClient(config, api).complete({ tier: "fast", messages: [], tools: [] });
    expect(response.toolCalls[0]).toMatchObject({ id: "c1", name: "echo", args: undefined, argsError: expect.any(String) });
  });

  it("forces a specific tool when asked", async () => {
    const { create, api } = fakeApi(reply({ content: "" }));
    await new OpenAiLlmClient(config, api).complete({ tier: "strong", messages: [], tools: [], forceTool: "submit_result" });
    expect(create.mock.calls[0][0]).toMatchObject({
      tool_choice: { type: "function", function: { name: "submit_result" } },
    });
  });

  it("omits tools when empty and maps assistant and tool messages", async () => {
    const { create, api } = fakeApi(reply({ content: "ok" }));
    await new OpenAiLlmClient(config, api).complete({
      tier: "standard",
      messages: [
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "echo", args: undefined }] },
        { role: "tool", toolCallId: "c1", content: "done" },
      ],
      tools: [],
    });
    const body = create.mock.calls[0][0];
    expect(body).not.toHaveProperty("tools");
    expect(body.messages).toEqual([
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "done" },
    ]);
  });

  it("defaults missing usage to zero tokens", async () => {
    const { api } = fakeApi({ choices: [{ message: { content: "x" } }] });
    const response = await new OpenAiLlmClient(config, api).complete({ tier: "fast", messages: [], tools: [] });
    expect(response).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });
});
