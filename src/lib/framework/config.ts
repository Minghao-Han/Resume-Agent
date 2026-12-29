import { z } from "zod";
import { DEFAULT_LLM_API_FORMAT, llmApiFormatSchema, type LlmApiFormat } from "./llmFormat";
import type { ModelTier } from "./types";

export type LlmConfig = { baseUrl?: string; apiFormat?: LlmApiFormat; apiKey: string; models: Record<ModelTier, string> };
export type LlmConfigResult = { ok: true; config: LlmConfig } | { ok: false; missing: string[] };
export type AgentFlags = {
  maxConcurrency: number;
  forceReplan: boolean;
  logResultMap: boolean;
  eventQueueCapacity: number;
};

type Source = Record<string, string | undefined>;

const nonEmpty = z.string().trim().min(1);
// A key with inner whitespace or control characters would end up in an HTTP header and be echoed in errors.
const apiKey = nonEmpty.refine((value) => !/[\s\p{Cc}]/u.test(value));

export function parseLlmConfig(source: Source): LlmConfigResult {
  const fields = {
    LLM_API_KEY: apiKey.safeParse(source.LLM_API_KEY),
    LLM_MODEL_FAST: nonEmpty.safeParse(source.LLM_MODEL_FAST),
    LLM_MODEL_STANDARD: nonEmpty.safeParse(source.LLM_MODEL_STANDARD),
    LLM_MODEL_STRONG: nonEmpty.safeParse(source.LLM_MODEL_STRONG),
    LLM_API_FORMAT: llmApiFormatSchema.safeParse(source.LLM_API_FORMAT?.trim() || DEFAULT_LLM_API_FORMAT),
  };
  // Key order of `fields` defines the order of the `missing` list.
  const missing = Object.entries(fields).filter(([, parsed]) => !parsed.success).map(([name]) => name);
  const { LLM_API_KEY: key, LLM_MODEL_FAST: fast, LLM_MODEL_STANDARD: standard, LLM_MODEL_STRONG: strong, LLM_API_FORMAT: format } = fields;
  if (!key.success || !fast.success || !standard.success || !strong.success || !format.success) return { ok: false, missing };
  const baseUrl = nonEmpty.safeParse(source.LLM_BASE_URL);
  return {
    ok: true,
    config: {
      ...(baseUrl.success ? { baseUrl: baseUrl.data } : {}),
      ...(format.data !== DEFAULT_LLM_API_FORMAT ? { apiFormat: format.data } : {}),
      apiKey: key.data,
      models: { fast: fast.data, standard: standard.data, strong: strong.data },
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
