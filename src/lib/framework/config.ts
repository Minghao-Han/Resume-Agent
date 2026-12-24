import { z } from "zod";
import type { ModelTier } from "./types";

export type LlmConfig = { baseUrl?: string; apiKey: string; models: Record<ModelTier, string> };
export type LlmConfigResult = { ok: true; config: LlmConfig } | { ok: false; missing: string[] };
export type AgentFlags = {
  maxConcurrency: number;
  forceReplan: boolean;
  logResultMap: boolean;
  eventQueueCapacity: number;
};

type Source = Record<string, string | undefined>;

const nonEmpty = z.string().min(1);

export function parseLlmConfig(source: Source): LlmConfigResult {
  // Order matters: it defines the order of the `missing` list.
  const required = ["LLM_API_KEY", "LLM_MODEL_FAST", "LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"] as const;
  const missing = required.filter((name) => !nonEmpty.safeParse(source[name]).success);
  if (missing.length > 0) return { ok: false, missing };
  const baseUrl = nonEmpty.safeParse(source.LLM_BASE_URL);
  return {
    ok: true,
    config: {
      ...(baseUrl.success ? { baseUrl: baseUrl.data } : {}),
      apiKey: source.LLM_API_KEY as string,
      models: {
        fast: source.LLM_MODEL_FAST as string,
        standard: source.LLM_MODEL_STANDARD as string,
        strong: source.LLM_MODEL_STRONG as string,
      },
    },
  };
}

const positiveInt = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive());

function intOr(value: string | undefined, fallback: number): number {
  const parsed = positiveInt.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

export function parseAgentFlags(source: Source): AgentFlags {
  const logFlag = source.AGENT_LOG_RESULT_MAP;
  return {
    maxConcurrency: intOr(source.AGENT_MAX_CONCURRENCY, 3),
    forceReplan: source.AGENT_FORCE_REPLAN === "1",
    logResultMap: logFlag === "1" ? true : logFlag === "0" ? false : source.NODE_ENV === "development",
    eventQueueCapacity: intOr(source.AGENT_EVENT_QUEUE_CAPACITY, 1000),
  };
}
