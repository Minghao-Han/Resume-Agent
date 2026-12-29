import { describe, it, expect, vi, afterEach } from "vitest";
import type { LlmRequest } from "@/lib/framework";
import { AppError } from "@/lib/errors";
import { parseEnv } from "./envFile";
import {
  LlmSettingsStore, llmSettingsInputSchema, testConnection, type EnvFileFs,
} from "./llmSettings";

function memoryEnvFs(initial: string | null): EnvFileFs & { content: string | null } {
  const fs = {
    content: initial,
    async read() { return fs.content; },
    async write(_path: string, content: string) { fs.content = content; },
  };
  return fs;
}

const full = "LLM_API_KEY='sk-secret-12345678'\nLLM_MODEL_FAST='f'\nLLM_MODEL_STANDARD='s'\nLLM_MODEL_STRONG='g'\n";
const input = { baseUrl: "", apiKey: "", modelFast: "f2", modelStandard: "s", modelStrong: "g" };

describe("LlmSettingsStore", () => {
  it("never includes the key in the view", async () => {
    const view = await new LlmSettingsStore("/d/.env", memoryEnvFs(full), {}).view();
    expect(view).toMatchObject({ apiKeySet: true, apiKeyLast4: "5678", missing: [] });
    expect(JSON.stringify(view)).not.toContain("sk-secret");
  });

  it("keeps the stored key when the input key is empty", async () => {
    const fs = memoryEnvFs(full);
    await new LlmSettingsStore("/d/.env", fs, {}).save(input);
    expect(parseEnv(fs.content!)).toMatchObject({ LLM_API_KEY: "sk-secret-12345678", LLM_MODEL_FAST: "f2" });
  });

  it("defaults old settings to Chat Completions and saves Responses without replacing the key", async () => {
    const fs = memoryEnvFs(full);
    const store = new LlmSettingsStore("/d/.env", fs, {});
    expect((await store.view()).apiFormat).toBe("chat-completions");

    expect(await store.save({ ...input, apiFormat: "responses" }))
      .toMatchObject({ apiFormat: "responses", apiKeySet: true, missing: [] });
    expect((await store.source()).LLM_API_FORMAT).toBe("responses");
    expect((await store.save(input)).apiFormat).toBe("responses");
  });

  it("keeps unrelated variables when saving", async () => {
    const fs = memoryEnvFs('DATABASE_URL="file:./dev.db"\n');
    await new LlmSettingsStore("/d/.env", fs, {}).save({ ...input, apiKey: "sk-new-key-0001" });
    expect(fs.content).toContain('DATABASE_URL="file:./dev.db"\n');
  });

  it("falls back to the process environment for keys the file does not have", async () => {
    const store = new LlmSettingsStore("/d/.env", memoryEnvFs("LLM_MODEL_FAST='file-fast'\n"),
      { LLM_MODEL_FAST: "env-fast", LLM_MODEL_STRONG: "env-strong" });
    expect(await store.source()).toMatchObject({ LLM_MODEL_FAST: "file-fast", LLM_MODEL_STRONG: "env-strong" });
  });

  it("keeps unrelated process variables in the source", async () => {
    const store = new LlmSettingsStore("/d/.env", memoryEnvFs(null), { NODE_ENV: "development", AGENT_FORCE_REPLAN: "1" });
    expect(await store.source()).toMatchObject({ NODE_ENV: "development", AGENT_FORCE_REPLAN: "1" });
  });

  it("lets a key that is present but empty in the file win over the process environment", async () => {
    const store = new LlmSettingsStore("/d/.env", memoryEnvFs("LLM_MODEL_FAST=\n"), { LLM_MODEL_FAST: "env-fast" });
    expect((await store.source()).LLM_MODEL_FAST).toBe("");
  });

  it("lists everything as missing when there is no file", async () => {
    const view = await new LlmSettingsStore("/d/.env", memoryEnvFs(null), {}).view();
    expect(view.missing).toEqual(["LLM_API_KEY", "LLM_MODEL_FAST", "LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"]);
  });

  it("gives no last four characters for a short key", async () => {
    const view = await new LlmSettingsStore("/d/.env", memoryEnvFs("LLM_API_KEY=test-key-1\n"), {}).view();
    expect(view).toMatchObject({ apiKeySet: true, apiKeyLast4: "" });
  });
});

describe("llmSettingsInputSchema", () => {
  it("rejects values that would break the env file", () => {
    expect(llmSettingsInputSchema.safeParse({ ...input, modelFast: "f\nDATABASE_URL=x" }).success).toBe(false);
    expect(llmSettingsInputSchema.safeParse({ ...input, apiKey: "a'b" }).success).toBe(false);
    expect(llmSettingsInputSchema.safeParse({ ...input, baseUrl: "ftp://x" }).success).toBe(false);
  });

  it("rejects a key containing whitespace", () => {
    expect(llmSettingsInputSchema.safeParse({ ...input, apiKey: "test key" }).success).toBe(false);
  });

  it("trims the fields it accepts", () => {
    expect(llmSettingsInputSchema.parse({ ...input, modelFast: " f " }).modelFast).toBe("f");
  });
});

const config = { apiKey: "k", models: { fast: "f", standard: "s", strong: "g" } };
const reply = { text: "ok", toolCalls: [], inputTokens: 1, outputTokens: 1 };

describe("testConnection", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("masks the key in an error message", async () => {
    const makeClient = () => ({ complete: async () => { throw new Error("bad key test-key-123"); } });
    const result = await testConnection({ ...config, apiKey: "test-key-123" }, { makeClient });
    expect(result.fast).toEqual({ ok: false, error: { code: "LLM_TEST_FAILED", params: { detail: "bad key ***" } } });
  });

  it("keeps the code of a coded error, masking the key in its parameters", async () => {
    const makeClient = () => ({ complete: async () => { throw new AppError("INTERNAL_ERROR", { detail: "refused test-key-123" }); } });
    const result = await testConnection({ ...config, apiKey: "test-key-123" }, { makeClient });
    expect(result.fast).toEqual({ ok: false, error: { code: "INTERNAL_ERROR", params: { detail: "refused ***" } } });
  });

  it("leaves the message alone when the key is empty", async () => {
    const makeClient = () => ({ complete: async () => { throw new Error("boom"); } });
    expect((await testConnection({ ...config, apiKey: "" }, { makeClient })).fast)
      .toEqual({ ok: false, error: { code: "LLM_TEST_FAILED", params: { detail: "boom" } } });
  });

  it("reports a throwing client factory per tier with the key masked", async () => {
    const makeClient = () => { throw new Error("cannot build with test-key-123"); };
    const failed = { ok: false, error: { code: "LLM_TEST_FAILED", params: { detail: "cannot build with ***" } } };
    expect(await testConnection({ ...config, apiKey: "test-key-123" }, { makeClient })).toEqual({
      fast: failed, standard: failed, strong: failed,
    });
  });

  it("reports each tier separately", async () => {
    const makeClient = () => ({
      complete: async (r: LlmRequest) => { if (r.tier === "strong") throw new Error("model not found"); return reply; },
    });
    expect(await testConnection(config, { makeClient })).toEqual({
      fast: { ok: true }, standard: { ok: true }, strong: { ok: false, error: { code: "LLM_TEST_FAILED", params: { detail: "model not found" } } },
    });
  });

  it("reports a tier that never answers as timed out", async () => {
    vi.useFakeTimers();
    const makeClient = () => ({ complete: () => new Promise<never>(() => {}) });
    const pending = testConnection(config, { makeClient, timeoutMs: 20000 });
    await vi.advanceTimersByTimeAsync(20000);
    expect((await pending).fast).toEqual({ ok: false, error: { code: "LLM_TEST_TIMEOUT" } });
  });
});
