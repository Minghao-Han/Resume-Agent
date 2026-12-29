import { z } from "zod";

export const llmApiFormatSchema = z.enum(["chat-completions", "responses"]);
export type LlmApiFormat = z.infer<typeof llmApiFormatSchema>;
export const DEFAULT_LLM_API_FORMAT: LlmApiFormat = "chat-completions";
