import { inspect } from "node:util";
import { describe, it, expect, vi } from "vitest";
import { ChatCompletionsAdapter } from "./chatCompletionsAdapter";

const config = { apiKey: "k", models: { fast: "m-fast", standard: "m-std", strong: "m-strong" } };
const reply = (message: Record<string, unknown>) => ({
  choices: [{ message }],
  usage: { prompt_tokens: 7, completion_tokens: 3 },
});
const fakeApi = (response: unknown) => {
  const create = vi.fn().mockResolvedValue(response);
  return { create, api: { chat: { completions: { create } } } };
};

describe("ChatCompletionsAdapter", () => {
  it("sends the model for the requested tier and the tools as functions", async () => {
    const { create, api } = fakeApi(reply({ content: "hi" }));
    await new ChatCompletionsAdapter(config, api).complete({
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
    const response = await new ChatCompletionsAdapter(config, api).complete({ tier: "fast", messages: [], tools: [] });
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
    const response = await new ChatCompletionsAdapter(config, api).complete({ tier: "fast", messages: [], tools: [] });
    expect(response.toolCalls[0]).toMatchObject({
      id: "c1", name: "echo", args: undefined,
      argsError: { code: "TOOL_ARGUMENTS_NOT_JSON", params: { detail: expect.any(String) } },
    });
  });

  it("forces a specific tool when asked", async () => {
    const { create, api } = fakeApi(reply({ content: "" }));
    await new ChatCompletionsAdapter(config, api).complete({ tier: "strong", messages: [], tools: [], forceTool: "submit_result" });
    expect(create.mock.calls[0][0]).toMatchObject({
      tool_choice: { type: "function", function: { name: "submit_result" } },
    });
  });

  describe("when the model rejects a forced tool choice", () => {
    const REJECTION = '400 tool_choice: type "tool" and "any" are not supported for this model.';
    const forced = { tier: "strong" as const, messages: [], tools: [], forceTool: "submit_result" };
    const rejectingApi = () => {
      const create = vi.fn(async (body: Record<string, unknown>) => {
        if (body.tool_choice) throw new Error(REJECTION);
        return reply({ content: "ok" });
      });
      return { create, api: { chat: { completions: { create } } } };
    };

    it("retries the same request without the forced choice", async () => {
      const { create, api } = rejectingApi();
      const response = await new ChatCompletionsAdapter(config, api).complete(forced);
      expect(response.text).toBe("ok");
      expect(create.mock.calls[1][0]).not.toHaveProperty("tool_choice");
    });

    it("stops forcing for that model on later calls", async () => {
      const { create, api } = rejectingApi();
      const client = new ChatCompletionsAdapter(config, api);
      await client.complete(forced);
      await client.complete(forced);
      expect(create).toHaveBeenCalledTimes(3);
    });

    it("keeps forcing for the other models", async () => {
      const { create, api } = rejectingApi();
      const client = new ChatCompletionsAdapter(config, api);
      await client.complete(forced);
      create.mockResolvedValueOnce(reply({ content: "" }));
      await client.complete({ ...forced, tier: "fast" });
      expect(create.mock.calls[2][0]).toHaveProperty("tool_choice");
    });

    it("does not retry an unrelated error", async () => {
      const create = vi.fn().mockRejectedValue(new Error("401 invalid api key"));
      const client = new ChatCompletionsAdapter(config, { chat: { completions: { create } } });
      await expect(client.complete(forced)).rejects.toThrow("401");
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  it("omits tools when empty and maps assistant and tool messages", async () => {
    const { create, api } = fakeApi(reply({ content: "ok" }));
    await new ChatCompletionsAdapter(config, api).complete({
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
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "done" },
    ]);
  });

  it("defaults missing usage to zero tokens", async () => {
    const { api } = fakeApi({ choices: [{ message: { content: "x" } }] });
    const response = await new ChatCompletionsAdapter(config, api).complete({ tier: "fast", messages: [], tools: [] });
    expect(response).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });

  it("removes the API key from an error thrown by the API", async () => {
    const create = vi.fn().mockRejectedValue(new Error('Headers.append: "Bearer test-key-123" is an invalid header value.'));
    const client = new ChatCompletionsAdapter({ ...config, apiKey: "test-key-123" }, { chat: { completions: { create } } });
    const error = await client.complete({ tier: "fast", messages: [], tools: [] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Headers.append: "Bearer ***" is an invalid header value.');
  });

  it("does not carry the API key along on a nested cause", async () => {
    const cause = new Error("invalid header: Bearer test-key-123");
    const create = vi.fn().mockRejectedValue(new Error("Connection error.", { cause }));
    const client = new ChatCompletionsAdapter({ ...config, apiKey: "test-key-123" }, { chat: { completions: { create } } });
    const error = await client.complete({ tier: "fast", messages: [], tools: [] }).catch((e: unknown) => e);
    expect(inspect(error, { depth: 10 })).not.toContain("test-key-123");
  });

  it("throws a readable error when the reply does not match the completion format", async () => {
    const { api } = fakeApi({ choices: [] });
    await expect(new ChatCompletionsAdapter(config, api).complete({ tier: "fast", messages: [], tools: [] }))
      .rejects.toMatchObject({ info: { code: "MODEL_REPLY_UNRECOGNIZED" } });
  });

  it("treats blank tool-call arguments as an empty object", async () => {
    const { api } = fakeApi(
      reply({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: "" } }] }),
    );
    const response = await new ChatCompletionsAdapter(config, api).complete({ tier: "fast", messages: [], tools: [] });
    expect(response.toolCalls[0]).toEqual({ id: "c1", name: "echo", args: {} });
  });
});
