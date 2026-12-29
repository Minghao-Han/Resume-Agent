import { ChatCompletionsAdapter } from "./chatCompletionsAdapter";
import type { LlmConfig } from "./config";
import type { LlmClient } from "./llm";
import { ResponsesAdapter } from "./responsesAdapter";

export function createLlmClient(config: LlmConfig): LlmClient {
  return config.apiFormat === "responses" ? new ResponsesAdapter(config) : new ChatCompletionsAdapter(config);
}
