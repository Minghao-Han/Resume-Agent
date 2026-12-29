import { describe, it, expect, vi } from "vitest";
import { handleGetLlmSettings, handlePutLlmSettings, handleTestLlm } from "./handlers";

function jsonRequest(method: string, body: unknown, contentType = "application/json"): Request {
  return new Request("http://localhost/api/settings/llm", {
    method,
    headers: { "content-type": contentType, host: "localhost:3000" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const view = { apiFormat: "chat-completions" as const, baseUrl: "", modelFast: "f", modelStandard: "s", modelStrong: "g", apiKeySet: true, apiKeyLast4: "5678", missing: [] };
const fullSource = { LLM_API_KEY: "sk-stored-key-9999", LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" };
const reply = { text: "ok", toolCalls: [], inputTokens: 1, outputTokens: 1 };
const lanRequest = (method: string) => new Request("http://192.168.1.20:3000/api/settings/llm", {
  method, headers: { "content-type": "application/json", host: "192.168.1.20:3000" }, body: "{}",
});

describe("handleGetLlmSettings", () => {
  it("returns the view on GET", async () => {
    const res = await handleGetLlmSettings(new Request("http://localhost/api/settings/llm", { headers: { host: "localhost:3000" } }), { view: async () => view, save: vi.fn(), source: vi.fn() });
    expect(await res.json()).toEqual(view);
  });

  it("refuses a request from another machine without reading the store", async () => {
    const store = { view: vi.fn(), save: vi.fn(), source: vi.fn() };
    const res = await handleGetLlmSettings(new Request("http://192.168.1.20:3000/api/settings/llm", { headers: { host: "192.168.1.20:3000" } }), store);
    expect(res.status).toBe(403);
    expect(store.view).not.toHaveBeenCalled();
  });

  it("answers a store failure with a JSON 500", async () => {
    const res = await handleGetLlmSettings(new Request("http://localhost/api/settings/llm", { headers: { host: "localhost:3000" } }), { view: async () => { throw new Error("disk gone"); }, save: vi.fn(), source: vi.fn() });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toEqual({ code: "INTERNAL_ERROR", params: { detail: "disk gone" } });
  });
});

describe("handlePutLlmSettings", () => {
  const saved = async () => view;

  it("refuses a request from another machine without touching the store", async () => {
    const store = { view: vi.fn(), save: vi.fn(), source: vi.fn() };
    expect((await handlePutLlmSettings(lanRequest("PUT"), store)).status).toBe(403);
    expect(store.view).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it("rejects a body that is not an object", async () => {
    const save = vi.fn();
    const res = await handlePutLlmSettings(jsonRequest("PUT", "[1]"), { view: saved, save, source: vi.fn() });
    expect(await res.json()).toMatchObject({ error: { code: "INVALID_REQUEST" }, issues: ["body"] });
    expect(save).not.toHaveBeenCalled();
  });

  it("requires the key again when the base URL changes", async () => {
    const save = vi.fn();
    const body = { baseUrl: "https://other.example/v1", apiKey: "", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body), { view: saved, save, source: vi.fn() });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "INVALID_REQUEST" }, issues: ["apiKey"] });
    expect(save).not.toHaveBeenCalled();
  });

  it("accepts a new base URL together with a new key", async () => {
    const save = vi.fn().mockResolvedValue(view);
    const body = { baseUrl: "https://other.example/v1", apiKey: "sk-new-key-0001", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    expect((await handlePutLlmSettings(jsonRequest("PUT", body), { view: saved, save, source: vi.fn() })).status).toBe(200);
  });

  it("accepts a new base URL without a key when none is stored", async () => {
    const save = vi.fn().mockResolvedValue(view);
    const body = { baseUrl: "https://other.example/v1", apiKey: "", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const store = { view: async () => ({ ...view, apiKeySet: false, apiKeyLast4: "" }), save, source: vi.fn() };
    expect((await handlePutLlmSettings(jsonRequest("PUT", body), store)).status).toBe(200);
  });
  it("saves a valid body and returns the new view", async () => {
    const save = vi.fn().mockResolvedValue(view);
    const body = { baseUrl: "", apiKey: "", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body), { view: saved, save, source: vi.fn() });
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
    expect(JSON.parse(text)).toMatchObject({ error: { code: "INVALID_REQUEST" }, issues: ["apiKey"] });
    expect(text).not.toContain("leak");
  });

  it("rejects a body that is not valid JSON with 400", async () => {
    const save = vi.fn();
    const res = await handlePutLlmSettings(jsonRequest("PUT", "{not json"), { view: vi.fn(), save, source: vi.fn() });
    expect(res.status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects a body that is not declared as JSON", async () => {
    const request = new Request("http://localhost/api/settings/llm", { method: "PUT", headers: { host: "localhost:3000" }, body: "{}" });
    expect((await handlePutLlmSettings(request, { view: vi.fn(), save: vi.fn(), source: vi.fn() })).status).toBe(415);
  });

  it("accepts a JSON content type with a charset", async () => {
    const save = vi.fn().mockResolvedValue(view);
    const body = { baseUrl: "", apiKey: "", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body, "application/json; charset=utf-8"), { view: saved, save, source: vi.fn() });
    expect(res.status).toBe(200);
  });

  it("masks the submitted key in an unexpected error", async () => {
    const save = vi.fn().mockRejectedValue(new Error("failed writing sk-new-key-0001"));
    const body = { baseUrl: "", apiKey: "sk-new-key-0001", modelFast: "f", modelStandard: "s", modelStrong: "g" };
    const res = await handlePutLlmSettings(jsonRequest("PUT", body), { view: saved, save, source: vi.fn() });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("sk-new-key-0001");
    expect(JSON.parse(text).error).toEqual({ code: "INTERNAL_ERROR", params: { detail: "failed writing ***" } });
  });
});

describe("handleTestLlm", () => {
  it("refuses a request from another machine without reading the store", async () => {
    const store = { view: vi.fn(), save: vi.fn(), source: vi.fn() };
    const makeClient = vi.fn();
    expect((await handleTestLlm(lanRequest("POST"), store, makeClient)).status).toBe(403);
    expect(store.source).not.toHaveBeenCalled();
    expect(makeClient).not.toHaveBeenCalled();
  });

  it("refuses to test an incomplete configuration", async () => {
    const makeClient = vi.fn();
    const res = await handleTestLlm(jsonRequest("POST", {}), { view: vi.fn(), save: vi.fn(), source: async () => ({}) }, makeClient);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "LLM_SETTINGS_INCOMPLETE" }, missing: expect.arrayContaining(["LLM_API_KEY"]) });
    expect(makeClient).not.toHaveBeenCalled();
  });

  it("tests every tier of the saved configuration", async () => {
    const makeClient = vi.fn().mockReturnValue({ complete: async () => reply });
    const res = await handleTestLlm(jsonRequest("POST", {}), { view: vi.fn(), save: vi.fn(), source: async () => fullSource }, makeClient);
    expect(await res.json()).toEqual({ fast: { ok: true }, standard: { ok: true }, strong: { ok: true } });
    expect(makeClient).toHaveBeenCalledWith({ apiKey: "sk-stored-key-9999", models: { fast: "f", standard: "s", strong: "g" } });
  });

  it("rejects a body that is not declared as JSON", async () => {
    const request = new Request("http://localhost/api/settings/llm/test", { method: "POST", headers: { host: "localhost:3000" }, body: "{}" });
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
