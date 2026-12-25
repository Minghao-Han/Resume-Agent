import { describe, it, expect, vi } from "vitest";
import { handleGetLlmSettings, handlePutLlmSettings, handleTestLlm } from "./handlers";

function jsonRequest(method: string, body: unknown, contentType = "application/json"): Request {
  return new Request("http://localhost/api/settings/llm", {
    method,
    headers: { "content-type": contentType },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const view = { baseUrl: "", modelFast: "f", modelStandard: "s", modelStrong: "g", apiKeySet: true, apiKeyLast4: "5678", missing: [] };
const fullSource = { LLM_API_KEY: "sk-stored-key-9999", LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" };
const reply = { text: "ok", toolCalls: [], inputTokens: 1, outputTokens: 1 };

describe("handleGetLlmSettings", () => {
  it("returns the view on GET", async () => {
    const res = await handleGetLlmSettings({ view: async () => view, save: vi.fn(), source: vi.fn() });
    expect(await res.json()).toEqual(view);
  });

  it("answers a store failure with a JSON 500", async () => {
    const res = await handleGetLlmSettings({ view: async () => { throw new Error("disk gone"); }, save: vi.fn(), source: vi.fn() });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "disk gone" });
  });
});

describe("handlePutLlmSettings", () => {
  it("saves a valid body and returns the new view", async () => {
    const save = vi.fn().mockResolvedValue(view);
    const body = { baseUrl: "", apiKey: "", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body), { view: vi.fn(), save, source: vi.fn() });
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(body);
  });

  it("rejects an invalid body with 400 and does not save", async () => {
    const save = vi.fn();
    const res = await handlePutLlmSettings(jsonRequest("PUT", { modelFast: 1 }), { view: vi.fn(), save, source: vi.fn() });
    expect(res.status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it("names the invalid fields without echoing the submitted values", async () => {
    const body = { baseUrl: "", apiKey: "sk-leak me-4321", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body), { view: vi.fn(), save: vi.fn(), source: vi.fn() });
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "请求内容不合法。", issues: ["apiKey"] });
    expect(text).not.toContain("leak");
  });

  it("rejects a body that is not valid JSON with 400", async () => {
    const save = vi.fn();
    const res = await handlePutLlmSettings(jsonRequest("PUT", "{not json"), { view: vi.fn(), save, source: vi.fn() });
    expect(res.status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects a body that is not declared as JSON", async () => {
    const request = new Request("http://localhost/api/settings/llm", { method: "PUT", body: "{}" });
    expect((await handlePutLlmSettings(request, { view: vi.fn(), save: vi.fn(), source: vi.fn() })).status).toBe(415);
  });

  it("accepts a JSON content type with a charset", async () => {
    const save = vi.fn().mockResolvedValue(view);
    const body = { baseUrl: "", apiKey: "", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body, "application/json; charset=utf-8"), { view: vi.fn(), save, source: vi.fn() });
    expect(res.status).toBe(200);
  });

  it("masks the submitted key in an unexpected error", async () => {
    const save = vi.fn().mockRejectedValue(new Error("failed writing sk-new-key-0001"));
    const body = { baseUrl: "", apiKey: "sk-new-key-0001", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body), { view: vi.fn(), save, source: vi.fn() });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("sk-new-key-0001");
  });
});

describe("handleTestLlm", () => {
  it("refuses to test an incomplete configuration", async () => {
    const makeClient = vi.fn();
    const res = await handleTestLlm(jsonRequest("POST", {}), { view: vi.fn(), save: vi.fn(), source: async () => ({}) }, makeClient);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ missing: expect.arrayContaining(["LLM_API_KEY"]) });
    expect(makeClient).not.toHaveBeenCalled();
  });

  it("tests every tier of the saved configuration", async () => {
    const makeClient = vi.fn().mockReturnValue({ complete: async () => reply });
    const res = await handleTestLlm(jsonRequest("POST", {}), { view: vi.fn(), save: vi.fn(), source: async () => fullSource }, makeClient);
    expect(await res.json()).toEqual({ fast: { ok: true }, standard: { ok: true }, strong: { ok: true } });
    expect(makeClient).toHaveBeenCalledWith({ apiKey: "sk-stored-key-9999", models: { fast: "f", standard: "s", strong: "g" } });
  });

  it("rejects a body that is not declared as JSON", async () => {
    const request = new Request("http://localhost/api/settings/llm/test", { method: "POST", body: "{}" });
    const makeClient = vi.fn();
    expect((await handleTestLlm(request, { view: vi.fn(), save: vi.fn(), source: async () => fullSource }, makeClient)).status).toBe(415);
    expect(makeClient).not.toHaveBeenCalled();
  });

  it("rejects a body carrying settings to test", async () => {
    const makeClient = vi.fn();
    const res = await handleTestLlm(jsonRequest("POST", { apiKey: "sk-other-key-1111" }), { view: vi.fn(), save: vi.fn(), source: async () => fullSource }, makeClient);
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("sk-other-key-1111");
    expect(makeClient).not.toHaveBeenCalled();
  });
});
