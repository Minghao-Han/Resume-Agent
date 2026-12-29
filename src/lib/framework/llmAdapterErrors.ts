import { errorDetail, errorInfo } from "../errors";
import type { LlmToolCall } from "./llm";

export function parseFunctionCall(id: string, name: string, raw: string): LlmToolCall {
  try {
    return { id, name, args: raw.trim() === "" ? {} : JSON.parse(raw) };
  } catch (error) {
    return {
      id, name, args: undefined,
      argsError: errorInfo("TOOL_ARGUMENTS_NOT_JSON", { detail: errorDetail(error) }),
    };
  }
}

/** SDK errors may quote request headers. Keep only the scrubbed top-level message. */
export function scrubLlmError(error: unknown, key: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(key ? message.split(key).join("***") : message);
}
