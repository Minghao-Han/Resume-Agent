import type { LlmClient, LlmMessage } from "./llm";
import type { LlmToolSpec, ModelTier, Usage } from "./types";

/** Default number of attempts for planning and skill resolution. */
export const DEFAULT_MAX_ATTEMPTS = 3;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; problems: string[] };

export type StructuredCallInput<T> = {
  llm: LlmClient;
  tier: ModelTier;
  system: string;
  user: string;
  /** The single tool the model is forced to call to submit its answer. */
  tool: LlmToolSpec;
  /** Validates the submitted args; problems are fed back to the model on failure. */
  parse(args: unknown): ParseResult<T>;
  maxAttempts: number;
  /** Builds the error thrown when every attempt fails, from the last attempt's problems. */
  toError(problems: string[]): Error;
};

function formatProblems(toolName: string, problems: string[]): string {
  return `The submission is invalid. Fix it and call ${toolName} again:\n${problems.map((p) => `- ${p}`).join("\n")}`;
}

/**
 * Forces the model to submit through one tool, validates the submission, and on failure feeds
 * the problems back and retries. Keeps the history valid: every tool call of a failed attempt is
 * answered by exactly one tool message; an attempt without tool calls is answered by a user message.
 */
export async function callStructuredTool<T>(input: StructuredCallInput<T>): Promise<{ value: T; usage: Usage }> {
  const { llm, tier, tool } = input;
  const maxAttempts = Math.max(1, input.maxAttempts);
  const messages: LlmMessage[] = [
    { role: "system", content: input.system },
    { role: "user", content: input.user },
  ];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let problems: string[] = [];

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const response = await llm.complete({ tier, messages: [...messages], tools: [tool], forceTool: tool.name });
    usage.inputTokens += response.inputTokens;
    usage.outputTokens += response.outputTokens;

    const submitted = response.toolCalls.find((call) => call.name === tool.name);
    if (!submitted) {
      problems = [`Did not call ${tool.name} to submit the result`];
    } else if (submitted.argsError) {
      problems = [submitted.argsError];
    } else {
      const parsed = input.parse(submitted.args);
      if (parsed.ok) return { value: parsed.value, usage };
      problems = parsed.problems;
    }

    const feedback = formatProblems(tool.name, problems);
    messages.push({ role: "assistant", content: response.text, toolCalls: response.toolCalls });
    if (response.toolCalls.length === 0) {
      messages.push({ role: "user", content: feedback });
    } else {
      for (const call of response.toolCalls) {
        const content = !submitted || call === submitted ? feedback : `Call only ${tool.name}`;
        messages.push({ role: "tool", toolCallId: call.id, content });
      }
    }
  }
  throw input.toError(problems);
}
