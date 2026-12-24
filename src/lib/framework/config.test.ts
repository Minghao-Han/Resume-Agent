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

  it("lists every missing variable", () => {
    expect(parseLlmConfig({ LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" })).toEqual({
      ok: false,
      missing: ["LLM_API_KEY", "LLM_MODEL_FAST"],
    });
  });

  it("treats empty strings as missing", () => {
    expect(parseLlmConfig({ ...full, LLM_API_KEY: "" })).toEqual({ ok: false, missing: ["LLM_API_KEY"] });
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
