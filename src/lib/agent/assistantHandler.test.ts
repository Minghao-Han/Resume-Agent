import { describe, it, expect, vi } from "vitest";
import type { RunResult } from "@/lib/framework";
import { wireEventSchema, type WireEvent } from "@/lib/generationEvents";
import {
  assistantBodySchema, handleAssistant, handleMentionables, type AssistantHandlerDeps,
} from "./assistantHandler";
import type { AssistantDeps } from "./assistantWorkflow";

const KEY = "sk-test-secret";
const okSettings: AssistantHandlerDeps["settings"] = {
  source: async () => ({ LLM_API_KEY: KEY, LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "x" }),
};
const succeededRun: RunResult = {
  runId: "r1", status: "succeeded", output: { reply: "好" }, resultMap: new Map(),
  usage: { durationMs: 1, inputTokens: 1, outputTokens: 1 },
};

function workflow(run: () => Promise<RunResult> = async () => succeededRun): AssistantDeps {
  return { runtime: { runSingleTask: run } };
}

function fakeDeps(over: Partial<AssistantHandlerDeps> = {}): AssistantHandlerDeps {
  return { settings: okSettings, startRun: () => workflow(), ...over };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/assistant", {
    method: "POST",
    headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function readEvents(response: Response): Promise<WireEvent[]> {
  const text = await response.text();
  return text.split("\n\n").filter((frame) => frame.length > 0).map((frame) => {
    const data = frame.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
    return wireEventSchema.parse(JSON.parse(data));
  });
}

const body = { message: "有哪些 skill?" };

describe("assistantBodySchema", () => {
  it("defaults the mentions and the history to empty", () => {
    expect(assistantBodySchema.parse(body)).toEqual({ message: "有哪些 skill?", mentionedSkills: [], history: [] });
  });

  it("rejects an empty message", () => {
    expect(assistantBodySchema.safeParse({ message: "  " }).success).toBe(false);
  });

  it("rejects a mention that is not a skill name", () => {
    expect(assistantBodySchema.safeParse({ ...body, mentionedSkills: ["../etc"] }).success).toBe(false);
  });

  it("rejects a history longer than 50 messages", () => {
    const history = Array.from({ length: 51 }, () => ({ role: "user", content: "x" }));
    expect(assistantBodySchema.safeParse({ ...body, history }).success).toBe(false);
  });

  it("rejects a history message longer than 20000 characters", () => {
    expect(assistantBodySchema.safeParse({ ...body, history: [{ role: "assistant", content: "x".repeat(20_001) }] }).success).toBe(false);
  });
});

describe("handleAssistant", () => {
  it("answers 403 to a request that is not from this machine and starts nothing", async () => {
    const startRun = vi.fn();
    const res = await handleAssistant(post(body, { host: "evil.example.com" }), fakeDeps({ startRun }));
    expect([res.status, startRun.mock.calls.length]).toEqual([403, 0]);
  });

  it("rejects a body that is not declared as JSON with 415", async () => {
    expect((await handleAssistant(post(body, { "content-type": "text/plain" }), fakeDeps())).status).toBe(415);
  });

  it("rejects an invalid body with 400 and its code without echoing the submitted values", async () => {
    const res = await handleAssistant(post({ message: "secret-text", mentionedSkills: ["Secret Name"] }), fakeDeps());
    const text = await res.text();
    expect([res.status, JSON.parse(text).error, text.includes("secret-text") || text.includes("Secret Name")])
      .toEqual([400, { code: "INVALID_REQUEST" }, false]);
  });

  it("answers 400 with the missing settings and starts nothing", async () => {
    const startRun = vi.fn();
    const res = await handleAssistant(post(body), fakeDeps({ settings: { source: async () => ({ LLM_MODEL_FAST: "f" }) }, startRun }));
    expect([res.status, (await res.json()).missing, startRun.mock.calls.length])
      .toEqual([400, ["LLM_API_KEY", "LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"], 0]);
  });

  it("streams the run's events and ends with RUN_FINISHED carrying the reply", async () => {
    const startRun: AssistantHandlerDeps["startRun"] = ({ subscribers }) => workflow(async () => {
      await subscribers[0].handle({ type: "RUN_STARTED", runId: "r1", seq: 1, ts: "t", data: { skill: "assistant" } });
      return succeededRun;
    });
    const events = await readEvents(await handleAssistant(post(body), fakeDeps({ startRun })));
    expect(events.map((e) => [e.type, e.data.reply])).toEqual([["RUN_STARTED", undefined], ["RUN_FINISHED", "好"]]);
  });

  it("gives the model the message, the mentioned skills and the request's history", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(succeededRun);
    const history = [{ role: "assistant", content: "上一轮的回复" }];
    const chat = { message: "把它改成快档", mentionedSkills: ["analyze-jd"], history };
    await readEvents(await handleAssistant(post(chat), fakeDeps({ startRun: () => ({ runtime: { runSingleTask } }) })));
    expect(runSingleTask).toHaveBeenCalledWith("assistant",
      { message: "把它改成快档", mentionedSkills: ["analyze-jd"], language: "English" }, history);
  });

  it.each([
    ["the zh cookie", { cookie: "locale=zh", "accept-language": "en-US" }, "Chinese"],
    ["the en cookie", { cookie: "locale=en", "accept-language": "zh-CN" }, "English"],
    ["no cookie and a Chinese browser", { "accept-language": "zh-CN,zh;q=0.9" }, "English"],
    ["no cookie", {}, "English"],
  ])("gives the model the interface language of %s", async (_name, headers, language) => {
    const runSingleTask = vi.fn().mockResolvedValue(succeededRun);
    await readEvents(await handleAssistant(post(body, headers), fakeDeps({ startRun: () => ({ runtime: { runSingleTask } }) })));
    expect(runSingleTask).toHaveBeenCalledWith("assistant", expect.objectContaining({ language }), []);
  });

  it("ends the stream with a failed RUN_FINISHED when the run throws", async () => {
    const startRun = () => workflow(async () => { throw new Error("boom"); });
    const events = await readEvents(await handleAssistant(post(body), fakeDeps({ startRun })));
    expect(events.at(-1)).toMatchObject({ type: "RUN_FINISHED", data: { status: "failed", error: { code: "RUN_CRASHED", params: { detail: "boom" } } } });
  });

  it("never sends the API key to the browser", async () => {
    const startRun = () => workflow(async () => { throw new Error(`401 for key ${KEY}`); });
    const text = await (await handleAssistant(post(body), fakeDeps({ startRun }))).text();
    expect([text.includes("401"), text.includes(KEY)]).toEqual([true, false]);
  });
});

describe("handleMentionables", () => {
  const get = (host = "localhost:3000") => new Request("http://localhost:3000/api/assistant/mentionables", { headers: { host } });

  it("lists every skill name as a mention", async () => {
    const res = await handleMentionables(get(), { skillNames: async () => ["analyze-jd", "planning"] });
    expect(await res.json()).toEqual([{ id: "analyze-jd", label: "analyze-jd" }, { id: "planning", label: "planning" }]);
  });

  it("answers 403 to a request that is not from this machine", async () => {
    expect((await handleMentionables(get("evil.example.com"), { skillNames: async () => [] })).status).toBe(403);
  });

  it("answers 500 with JSON when the skills cannot be read", async () => {
    const res = await handleMentionables(get(), { skillNames: async () => { throw new Error("EACCES"); } });
    expect(res.status).toBe(500);
  });
});
