import { describe, it, expect } from "vitest";
import { parseAgentFlags, parseLlmConfig } from "./config";

const full = { LLM_API_KEY: "k", LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" };

describe("parseLlmConfig", () => {
  it("parses a complete config", () => {
    expect(parseLlmConfig({ ...full, LLM_BASE_URL: "http://x/v1" })).toEqual({
      ok: true,
      config: { baseUrl: "http://x/v1", apiKey: "k", models: { fast: "f", standard: "s", strong: "g" } },
    });
  });

  it("accepts Responses and reports invalid API formats", () => {
    expect(parseLlmConfig({ ...full, LLM_API_FORMAT: " responses " }))
      .toMatchObject({ ok: true, config: { apiFormat: "responses" } });
    expect(parseLlmConfig({ ...full, LLM_API_FORMAT: "response" }))
      .toEqual({ ok: false, missing: ["LLM_API_FORMAT"] });
  });

  it("lists every missing variable", () => {
    expect(parseLlmConfig({ LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" })).toEqual({
      ok: false,
      missing: ["LLM_API_KEY", "LLM_MODEL_FAST"],
    });
  });

  it("treats empty strings as missing", () => {
    expect(parseLlmConfig({ ...full, LLM_API_KEY: "" })).toEqual({ ok: false, missing: ["LLM_API_KEY"] });
  });

  it("trims surrounding whitespace from values", () => {
    const result = parseLlmConfig({ ...full, LLM_API_KEY: " test-key-123\n", LLM_MODEL_FAST: " f " });
    expect(result).toMatchObject({ ok: true, config: { apiKey: "test-key-123", models: { fast: "f" } } });
  });

  it("reports a key with an embedded newline as missing", () => {
    expect(parseLlmConfig({ ...full, LLM_API_KEY: "test-key\n123" })).toEqual({ ok: false, missing: ["LLM_API_KEY"] });
  });
});

describe("parseAgentFlags", () => {
  it("applies flag defaults", () => {
    expect(parseAgentFlags({ NODE_ENV: "production" })).toEqual({
      maxConcurrency: 3, forceReplan: false, logResultMap: false, eventQueueCapacity: 1000,
    });
  });

  it("turns on result-map logging in development", () => {
    expect(parseAgentFlags({ NODE_ENV: "development" }).logResultMap).toBe(true);
  });

  it("lets an explicit AGENT_LOG_RESULT_MAP override NODE_ENV", () => {
    expect(parseAgentFlags({ NODE_ENV: "development", AGENT_LOG_RESULT_MAP: "0" }).logResultMap).toBe(false);
  });

  it("falls back to defaults for non-positive-integer numbers", () => {
    const flags = parseAgentFlags({ AGENT_MAX_CONCURRENCY: "0", AGENT_EVENT_QUEUE_CAPACITY: "abc" });
    expect(flags.maxConcurrency).toBe(3);
    expect(flags.eventQueueCapacity).toBe(1000);
  });
});
