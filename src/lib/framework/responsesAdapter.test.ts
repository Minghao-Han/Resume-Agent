import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { errorInfo } from "../errors";
import type { LlmConfig } from "./config";
import { EventBus } from "./events";
import { createLlmClient } from "./llmFactory";
import { runTask } from "./react";
import { callStructuredTool } from "./structuredCall";
import { defineTool, ToolRegistry } from "./tool";

const config: LlmConfig = {
  apiKey: "test-key",
  baseUrl: "https://test.invalid/v1",
  models: { fast: "luna", standard: "sol", strong: "astra" },
};

function mockProvider() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function response(output: unknown[], status = "completed") {
  return Response.json({ status, output, usage: { input_tokens: 7, output_tokens: 3 } });
}

function functionCall(name: string, args: string, callId: string) {
  return {
    type: "function_call", id: `fc_${callId}`, call_id: callId, name, arguments: args, status: "completed",
  };
}

function textMessage(text: string) {
  return {
    type: "message", id: "msg_text", role: "assistant", status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("LLM adapter selection", () => {
  it("uses Chat Completions with an existing configuration", async () => {
    const fetch = mockProvider();
    fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "pong" } }] }));

    const client = createLlmClient(config);
    const result = await client.complete({ tier: "fast", messages: [{ role: "user", content: "ping" }], tools: [] });

    expect(fetch.mock.calls[0][0]).toBe("https://test.invalid/v1/chat/completions");
    expect(result.text).toBe("pong");
  });

  it("reads Responses text and counts tokens", async () => {
    const fetch = mockProvider();
    fetch.mockResolvedValueOnce(response([textMessage("pong")]));

    const client = createLlmClient({ ...config, apiFormat: "responses" });
    const result = await client.complete({ tier: "fast", messages: [{ role: "user", content: "ping" }], tools: [] });

    expect(fetch.mock.calls[0][0]).toBe("https://test.invalid/v1/responses");
    expect(result).toMatchObject({ text: "pong", toolCalls: [], inputTokens: 7, outputTokens: 3 });
  });
});

describe("Responses tool calling", () => {
  it("runs an agent task and sends its tool result back with the original response items", async () => {
    const fetch = mockProvider();
    const reasoning = { type: "reasoning", id: "rs_test", summary: [], encrypted_content: "opaque-test-data" };
    const echoCall = functionCall("echo", '{"text":"hello"}', "call_echo");
    fetch.mockResolvedValueOnce(response([reasoning, echoCall]));
    fetch.mockResolvedValueOnce(response([functionCall("submit_result", '{"answer":"hello"}', "call_submit")]));

    const tools = new ToolRegistry();
    tools.register(defineTool({
      name: "echo", description: "Return the input.", access: "read",
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => text,
    }));
    const result = await runTask({
      runId: "run", taskIndex: 0, title: "Echo",
      skill: {
        kind: "step", name: "echo-skill", description: "Echo a word.", tools: ["echo"], modelTier: "strong",
        maxSteps: 2, output: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
        references: [], generated: false, prompt: "",
      },
      systemPrompt: "Use the echo tool.", instruction: "Echo the input.", input: "hello", deps: [],
    }, {
      tools, llm: createLlmClient({ ...config, apiFormat: "responses" }), bus: new EventBus({ capacity: 50 }),
    });

    expect(result).toMatchObject({
      status: "succeeded", output: { answer: "hello" }, steps: 2, inputTokens: 14, outputTokens: 6,
    });
    const [first, second] = fetch.mock.calls.map(([, request]) => JSON.parse(String(request?.body)));
    expect(first).toMatchObject({
      model: "astra", store: false, include: ["reasoning.encrypted_content"],
      input: [{ role: "system", content: "Use the echo tool." }, { role: "user" }],
      tools: [
        { type: "function", name: "echo", strict: false },
        { type: "function", name: "submit_result", strict: false },
      ],
    });
    expect(second.input.slice(2)).toEqual([
      reasoning,
      echoCall,
      { type: "function_call_output", call_id: "call_echo", output: "hello" },
    ]);
  });

  it("retries a malformed structured answer with a forced function and matching call ID", async () => {
    const fetch = mockProvider();
    const invalidCall = functionCall("submit_plan", "not-json", "call_invalid");
    fetch.mockResolvedValueOnce(response([invalidCall]));
    fetch.mockResolvedValueOnce(response([functionCall("submit_plan", '{"valid":true}', "call_retry")]));

    const result = await callStructuredTool({
      llm: createLlmClient({ ...config, apiFormat: "responses" }),
      tier: "standard",
      system: "Plan the work.",
      user: "Create a plan.",
      tool: { name: "submit_plan", description: "Return the plan.", parameters: { type: "object" } },
      parse: (args) => z.object({ valid: z.literal(true) }).safeParse(args).success
        ? { ok: true, value: true }
        : { ok: false, problems: [errorInfo("TOOL_ARGUMENTS_NOT_JSON", { detail: "Invalid plan" })] },
      maxAttempts: 2,
      toError: () => new Error("Planning failed"),
    });

    expect(result.value).toBe(true);
    const second = JSON.parse(String(fetch.mock.calls[1][1]?.body));
    expect(second.tool_choice).toEqual({ type: "function", name: "submit_plan" });
    expect(second.input.slice(2)).toEqual([
      invalidCall,
      { type: "function_call_output", call_id: "call_invalid", output: expect.stringContaining("invalid") },
    ]);
  });

  it("rejects incomplete output before executing its tool calls", async () => {
    const fetch = mockProvider();
    fetch.mockResolvedValueOnce(response([functionCall("echo", "{}", "call_partial")], "incomplete"));
    const client = createLlmClient({ ...config, apiFormat: "responses" });

    await expect(client.complete({ tier: "fast", messages: [], tools: [] }))
      .rejects.toMatchObject({ info: { code: "MODEL_REPLY_UNRECOGNIZED" } });
  });

  it("removes the API key from SDK errors", async () => {
    const fetch = mockProvider();
    fetch.mockResolvedValueOnce(Response.json({ error: { message: "Invalid key test-key" } }, { status: 401 }));
    const client = createLlmClient({ ...config, apiFormat: "responses" });

    await expect(client.complete({ tier: "fast", messages: [], tools: [] }))
      .rejects.toThrow("Invalid key ***");
  });
});
