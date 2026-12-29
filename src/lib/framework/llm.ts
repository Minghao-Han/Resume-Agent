import type { ErrorInfo } from "../errors";
import type { LlmToolSpec, ModelTier } from "./types";

/** Opaque provider state, carried within a run and omitted from JSON logs. */
export const llmContinuation = Symbol("llmContinuation");

/** `argsError` is set when the arguments could not be read; the model is told its English text. */
export type LlmToolCall = { id: string; name: string; args: unknown; argsError?: ErrorInfo };
export type LlmMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: LlmToolCall[]; [llmContinuation]?: object }
  | { role: "tool"; toolCallId: string; content: string };
export type LlmRequest = { tier: ModelTier; messages: LlmMessage[]; tools: LlmToolSpec[]; forceTool?: string };
export type LlmResponse = { text: string; toolCalls: LlmToolCall[]; inputTokens: number; outputTokens: number; [llmContinuation]?: object };
export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResponse>;
}
/** Carries the provider's continuation into the next model request. */
export function assistantMessage(response: LlmResponse): LlmMessage {
  const continuation = response[llmContinuation];
  return {
    role: "assistant",
    content: response.text,
    ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
    ...(continuation ? { [llmContinuation]: continuation } : {}),
  };
}
