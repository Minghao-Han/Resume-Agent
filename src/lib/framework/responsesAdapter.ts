import OpenAI from "openai";
import type { FunctionTool, Response, ResponseInputItem } from "openai/resources/responses/responses";
import { AppError } from "../errors";
import type { LlmConfig } from "./config";
import { llmContinuation, type LlmClient, type LlmMessage, type LlmRequest, type LlmResponse } from "./llm";
import { parseFunctionCall, scrubLlmError } from "./llmAdapterErrors";

export class ResponsesAdapter implements LlmClient {
  private readonly client: OpenAI;
  private readonly history = new WeakMap<object, ResponseInputItem[]>();

  constructor(private readonly config: LlmConfig) {
    this.client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseUrl, maxRetries: 2 });
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    let response: Response;
    try {
      response = await this.client.responses.create({
        model: this.config.models[request.tier],
        input: request.messages.flatMap((message) => this.toInput(message)),
        store: false,
        include: ["reasoning.encrypted_content"],
        ...(request.tools.length > 0 ? {
          tools: request.tools.map((tool): FunctionTool => ({ type: "function", ...tool, strict: false })),
        } : {}),
        ...(request.forceTool ? { tool_choice: { type: "function", name: request.forceTool } } : {}),
      });
    } catch (error) {
      throw scrubLlmError(error, this.config.apiKey);
    }
    if (!Array.isArray(response.output) || (response.status && response.status !== "completed")) {
      throw new AppError("MODEL_REPLY_UNRECOGNIZED");
    }

    const replay: ResponseInputItem[] = [];
    const text: string[] = [];
    const toolCalls: LlmResponse["toolCalls"] = [];
    for (const item of response.output) {
      switch (item.type) {
        case "reasoning":
          replay.push(item);
          break;
        case "function_call":
          replay.push(item);
          toolCalls.push(parseFunctionCall(item.call_id, item.name, item.arguments));
          break;
        case "message":
          replay.push(item);
          for (const part of item.content) {
            if (part.type === "output_text") text.push(part.text);
            if (part.type === "refusal") text.push(part.refusal);
          }
          break;
      }
    }
    const continuation = {};
    this.history.set(continuation, replay);
    return {
      text: text.join(""),
      toolCalls,
      inputTokens: response.usage?.input_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
      [llmContinuation]: continuation,
    };
  }

  private toInput(message: LlmMessage): ResponseInputItem[] {
    if (message.role === "tool") {
      return [{ type: "function_call_output", call_id: message.toolCallId, output: message.content }];
    }
    if (message.role !== "assistant") {
      return [{ role: message.role, content: message.content }];
    }

    const continuation = message[llmContinuation];
    const replay = continuation && this.history.get(continuation);
    if (replay) return replay;

    const items: ResponseInputItem[] = [];
    if (message.content !== "") items.push({ role: "assistant", content: message.content });
    for (const call of message.toolCalls ?? []) {
      items.push({
        type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.args ?? {}),
      });
    }
    return items;
  }
}
