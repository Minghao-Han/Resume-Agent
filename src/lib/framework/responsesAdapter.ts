import OpenAI from "openai";
import type { FunctionTool, Response, ResponseCreateParamsNonStreaming, ResponseInputItem } from "openai/resources/responses/responses";
import { AppError } from "../errors";
import type { LlmConfig } from "./config";
import { llmContinuation, type LlmClient, type LlmMessage, type LlmRequest, type LlmResponse, type LlmSession } from "./llm";
import { parseFunctionCall, scrubLlmError } from "./llmAdapterErrors";
import { openResponsesSocket } from "./responsesSocket";

export class ResponsesAdapter implements LlmClient {
  private readonly client: OpenAI;
  private readonly history = new WeakMap<object, ResponseInputItem[]>();

  constructor(private readonly config: LlmConfig) {
    this.client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseUrl, maxRetries: 2 });
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    try {
      return this.fromResponse(await this.client.responses.create(this.toRequest(request, request.messages)));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw scrubLlmError(error, this.config.apiKey);
    }
  }

  openSession(): LlmSession {
    // OpenAI's WebSocket protocol is separate from HTTP Responses compatibility.
    if (this.client.baseURL.replace(/\/$/, "") !== "https://api.openai.com/v1") {
      return { client: this, close() {} };
    }

    const socket = openResponsesSocket(this.client);
    let previous: { id: string; messageCount: number; marker: object } | undefined;
    let fallback = false;
    let closed = false;

    return {
      close() {
        closed = true;
        socket.close();
      },
      client: {
        complete: async (request) => {
          if (closed) throw new Error("The model session is closed.");
          if (fallback) return this.complete(request);

          const assistant = previous && request.messages[previous.messageCount];
          const continuing = assistant?.role === "assistant" && assistant[llmContinuation] === previous?.marker;
          const messages = continuing && previous ? request.messages.slice(previous.messageCount + 1) : request.messages;
          const body = this.toRequest(request, messages, true);
          if (continuing && previous) body.previous_response_id = previous.id;

          let response: Response;
          try {
            response = await socket.create(body);
          } catch (error) {
            if (closed) throw scrubLlmError(error, this.config.apiKey);
            // HTTP replay recovers when a socket fails or its previous response is no longer available.
            fallback = true;
            socket.close();
            return this.complete(request);
          }

          const result = this.fromResponse(response);
          const marker = result[llmContinuation];
          previous = marker && response.id ? { id: response.id, messageCount: request.messages.length, marker } : undefined;
          return result;
        },
      },
    };
  }

  private toRequest(request: LlmRequest, messages: LlmMessage[], chained = false): ResponseCreateParamsNonStreaming {
    return {
      model: this.config.models[request.tier],
      input: messages.flatMap((message) => this.toInput(message, chained)),
      store: false,
      include: ["reasoning.encrypted_content"],
      ...(request.tools.length > 0 ? {
        tools: request.tools.map((tool): FunctionTool => ({ type: "function", ...tool, strict: false })),
      } : {}),
      ...(request.forceTool ? { tool_choice: { type: "function", name: request.forceTool } } : {}),
    };
  }

  private fromResponse(response: Response): LlmResponse {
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

  private toInput(message: LlmMessage, chained: boolean): ResponseInputItem[] {
    if (message.role === "tool") {
      return [{ type: "function_call_output", call_id: message.toolCallId, output: message.content }];
    }
    if (message.role !== "assistant") {
      return [{ role: chained && message.role === "system" ? "developer" : message.role, content: message.content }];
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
