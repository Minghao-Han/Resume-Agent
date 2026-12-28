import { describe, it, expect, vi } from "vitest";
import type { RunResult } from "@/lib/framework";
import { wireEventSchema, type WireEvent } from "@/lib/generationEvents";
import { distillBodySchema, handleDistill, type DistillHandlerDeps } from "./distillHandler";
import type { DistillDeps } from "./distillWorkflow";

const KEY = "sk-test-secret";
const okSettings: DistillHandlerDeps["settings"] = {
  source: async () => ({ LLM_API_KEY: KEY, LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "x" }),
};

const highlight = {
  title: "迁移消息队列", situation: "", task: "", action: "迁到 Kafka", result: "", quantify: "",
  resumeBullet: "Migrated the queue to Kafka", tags: ["backend"], skills: ["Kafka"],
};
const succeededRun: RunResult = {
  runId: "r1", status: "succeeded", output: { reply: "好", highlights: [highlight] }, resultMap: new Map(),
  usage: { durationMs: 1, inputTokens: 1, outputTokens: 1 },
};

function workflow(run: () => Promise<RunResult> = async () => succeededRun): DistillDeps {
  return { runtime: { runSingleTask: run } };
}

function fakeDeps(over: Partial<DistillHandlerDeps> = {}): DistillHandlerDeps {
  return { settings: okSettings, startRun: () => workflow(), ...over };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/experience/distill", {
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

const experience = { type: "intern", title: "后端实习", org: "Acme", rawInput: "把队列迁到了 Kafka" };
const body = { experience };

describe("distillBodySchema", () => {
  it("defaults the message, highlights, mentions and history to empty", () => {
    expect(distillBodySchema.parse(body)).toEqual({ experience, message: "", highlights: [], mentionedIndexes: [], history: [] });
  });

  it("fills the fields a manually added highlight lacks", () => {
    const parsed = distillBodySchema.parse({ ...body, message: "改短", highlights: [{ title: "手写" }] });
    expect(parsed.highlights[0]).toMatchObject({ title: "手写", quantify: "", skills: [] });
  });

  it("rejects an extraction without any raw text", () => {
    expect(distillBodySchema.safeParse({ experience: { ...experience, rawInput: "  " } }).success).toBe(false);
  });

  it("accepts a chat message when there is no raw text", () => {
    expect(distillBodySchema.safeParse({ experience: { ...experience, rawInput: "" }, message: "加一条" }).success).toBe(true);
  });

  it("rejects a mention of a highlight that is not in the list", () => {
    const parsed = distillBodySchema.safeParse({ ...body, message: "改", highlights: [highlight], mentionedIndexes: [1] });
    expect(parsed.success).toBe(false);
  });

  it("rejects a history longer than 200 messages", () => {
    const history = Array.from({ length: 201 }, () => ({ role: "user", content: "x" }));
    expect(distillBodySchema.safeParse({ ...body, history }).success).toBe(false);
  });

  it("rejects a history message longer than 60000 characters", () => {
    const history = [{ role: "user", content: "x".repeat(60_001) }];
    expect(distillBodySchema.safeParse({ ...body, history }).success).toBe(false);
  });
});

describe("handleDistill", () => {
  it("answers 403 to a request that is not from this machine and starts nothing", async () => {
    const startRun = vi.fn();
    const res = await handleDistill(post(body, { host: "evil.example.com" }), fakeDeps({ startRun }));
    expect(res.status).toBe(403);
    expect(startRun).not.toHaveBeenCalled();
  });

  it("rejects a body that is not declared as JSON with 415", async () => {
    const res = await handleDistill(post(body, { "content-type": "text/plain" }), fakeDeps());
    expect(res.status).toBe(415);
  });

  it("rejects an empty raw text with 400 and its code without echoing the submitted values", async () => {
    const res = await handleDistill(post({ experience: { ...experience, rawInput: " ", title: "secret-title" } }), fakeDeps());
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ error: { code: "RAW_INPUT_EMPTY" }, issues: ["experience.rawInput"] });
    expect(text).not.toContain("secret-title");
  });

  it("answers 400 with the missing settings and starts nothing", async () => {
    const startRun = vi.fn();
    const res = await handleDistill(post(body), fakeDeps({ settings: { source: async () => ({ LLM_MODEL_FAST: "f" }) }, startRun }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "LLM_CONFIG_INCOMPLETE" }, missing: ["LLM_API_KEY", "LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"],
    });
    expect(startRun).not.toHaveBeenCalled();
  });

  it("streams the run's events and ends with RUN_FINISHED carrying the highlights", async () => {
    const startRun: DistillHandlerDeps["startRun"] = ({ subscribers }) => workflow(async () => {
      await subscribers[0].handle({ type: "RUN_STARTED", runId: "r1", seq: 1, ts: "t", data: { skill: "extract-highlights" } });
      return succeededRun;
    });
    const res = await handleDistill(post(body), fakeDeps({ startRun }));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await readEvents(res);
    expect(events.map((e) => e.type)).toEqual(["RUN_STARTED", "RUN_FINISHED"]);
    expect(events.at(-1)?.data).toMatchObject({ status: "succeeded", reply: "好", highlights: [highlight] });
  });

  it("starts the run with the parsed config and flags", async () => {
    const startRun = vi.fn(() => workflow());
    await readEvents(await handleDistill(post(body), fakeDeps({ startRun })));
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ apiKey: KEY }), flags: expect.any(Object), subscribers: [expect.objectContaining({ name: "sse" })],
    }));
  });

  it("gives the model the numbered current highlights, the mentions and the request's history", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(succeededRun);
    const history = [{ role: "assistant", content: "上一轮的回复" }];
    const chat = { experience, message: "改短第 1 条", highlights: [{ id: "h1", ...highlight }], mentionedIndexes: [0], history };
    await readEvents(await handleDistill(post(chat), fakeDeps({ startRun: () => ({ runtime: { runSingleTask } }) })));
    expect(runSingleTask).toHaveBeenCalledWith("extract-highlights", {
      experience, message: "改短第 1 条", currentHighlights: [{ index: 0, ...highlight }], mentionedIndexes: [0], language: "English",
    }, history);
  });

  it.each([
    ["the zh cookie", { cookie: "locale=zh", "accept-language": "en-US" }, "Chinese"],
    ["the en cookie", { cookie: "locale=en", "accept-language": "zh-CN" }, "English"],
    ["no cookie and a Chinese browser", { "accept-language": "zh-CN,zh;q=0.9" }, "English"],
    ["no cookie", {}, "English"],
  ])("gives the model the interface language of %s", async (_name, headers, language) => {
    const runSingleTask = vi.fn().mockResolvedValue(succeededRun);
    await readEvents(await handleDistill(post(body, headers), fakeDeps({ startRun: () => ({ runtime: { runSingleTask } }) })));
    expect(runSingleTask).toHaveBeenCalledWith("extract-highlights", expect.objectContaining({ message: "", language }), []);
  });

  it("ends the stream with a failed RUN_FINISHED when the run throws", async () => {
    const startRun = () => workflow(async () => { throw new Error("boom"); });
    const events = await readEvents(await handleDistill(post(body), fakeDeps({ startRun })));
    expect(events.at(-1)).toMatchObject({ type: "RUN_FINISHED", data: { status: "failed", error: { code: "RUN_CRASHED", params: { detail: "boom" } } } });
  });

  it("never sends the API key to the browser", async () => {
    const startRun = () => workflow(async () => { throw new Error(`401 for key ${KEY}`); });
    const text = await (await handleDistill(post(body), fakeDeps({ startRun }))).text();
    expect(text).toContain("401");
    expect(text).not.toContain(KEY);
  });
});
