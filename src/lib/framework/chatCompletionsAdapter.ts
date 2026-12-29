import OpenAI from "openai";
import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import { z } from "zod";
import { AppError } from "../errors";
import type { LlmConfig } from "./config";
import type { LlmClient, LlmMessage, LlmRequest, LlmResponse } from "./llm";
import { parseFunctionCall, scrubLlmError } from "./llmAdapterErrors";

export type ChatCompletionsApi = {
  chat: { completions: { create(body: Record<string, unknown>): Promise<unknown> } };
};

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).nullish(),
});

function toWireMessage(message: LlmMessage): Record<string, unknown> {
  switch (message.role) {
    case "tool":
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    case "assistant":
      return {
        role: "assistant",
        // An assistant turn that only calls tools has no text; the wire format wants null there.
        content: message.content === "" && message.toolCalls && message.toolCalls.length > 0 ? null : message.content,
        ...(message.toolCalls && message.toolCalls.length > 0
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
              })),
            }
          : {}),
      };
    default:
      return { role: message.role, content: message.content };
  }
}

function rejectsForcedChoice(err: unknown): boolean {
  return /tool_choice/i.test(err instanceof Error ? err.message : String(err));
}

export class ChatCompletionsAdapter implements LlmClient {
  private readonly api: ChatCompletionsApi;
  /** Models that answered a forced tool choice with a rejection; forcing is skipped for them. */
  private readonly noForcedChoice = new Set<string>();

  constructor(
    private readonly config: LlmConfig,
    api?: ChatCompletionsApi,
  ) {
    if (api) {
      this.api = api;
    } else {
      const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseUrl, maxRetries: 2 });
      this.api = {
        chat: {
          completions: {
            create: (body) => client.chat.completions.create(body as unknown as ChatCompletionCreateParamsNonStreaming),
          },
        },
      };
    }
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const body: Record<string, unknown> = {
      model: this.config.models[request.tier],
      messages: request.messages.map(toWireMessage),
    };
    if (request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      }));
    }
    const model = this.config.models[request.tier];
    if (request.forceTool && !this.noForcedChoice.has(model)) {
      body.tool_choice = { type: "function", function: { name: request.forceTool } };
    }
    let reply: unknown;
    try {
      reply = await this.api.chat.completions.create(body);
    } catch (err) {
      // Some models reject a forced tool choice outright. Forcing is only an aid: every caller
      // already handles a reply without the expected tool call, so fall back to a free choice.
      if (!body.tool_choice || !rejectsForcedChoice(err)) throw scrubLlmError(err, this.config.apiKey);
      this.noForcedChoice.add(model);
      delete body.tool_choice;
      try {
        reply = await this.api.chat.completions.create(body);
      } catch (retryErr) {
        throw scrubLlmError(retryErr, this.config.apiKey);
      }
    }
    const result = completionSchema.safeParse(reply);
    if (!result.success) throw new AppError("MODEL_REPLY_UNRECOGNIZED");
    const parsed = result.data;
    const message = parsed.choices[0].message;
    return {
      text: message.content ?? "",
      toolCalls: (message.tool_calls ?? []).map(({ id, function: fn }) => parseFunctionCall(id, fn.name, fn.arguments)),
      inputTokens: parsed.usage?.prompt_tokens ?? 0,
      outputTokens: parsed.usage?.completion_tokens ?? 0,
    };
  }
}
