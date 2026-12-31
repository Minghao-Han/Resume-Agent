import { describe, it, expect, vi } from "vitest";
import type { RunResult } from "@/lib/framework";
import { wireEventSchema, type WireEvent } from "@/lib/generationEvents";
import { generateBodySchema, handleGenerate, type GenerateDeps } from "./generateHandler";
import type { WorkflowDeps } from "./resumeWorkflow";

const KEY = "sk-test-secret";
const okSettings: GenerateDeps["settings"] = {
  source: async () => ({ LLM_API_KEY: KEY, LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "x" }),
};

const succeededRun: RunResult = {
  runId: "r1", status: "succeeded",
  output: { typstSource: "= Resume", company: "Acme", role: "Backend", explanation: "ok" },
  resultMap: new Map([[1, {
    status: "succeeded", title: "生成", skill: "refine-resume", output: { typstSource: "= Resume" },
    durationMs: 1, inputTokens: 1, outputTokens: 1, steps: 1,
  }]]),
  usage: { durationMs: 1, inputTokens: 1, outputTokens: 1 },
};

const profile = { name: "", phone: "", email: "", location: "", github: "", linkedin: "", educations: [], skills: [] };
const data: WorkflowDeps["data"] = {
  listExperiences: async () => [],
  getProfile: async () => profile,
  getTemplateSource: async () => "= Template",
  getHighlights: async () => [],
};

function workflow(run: () => Promise<RunResult> = async () => succeededRun): WorkflowDeps {
  return {
    data,
    fetchJd: async (url) => ({ url, text: "Backend Engineer", truncated: false }),
    runtime: { runPlan: run, runSingleTask: run },
    engine: {
      compileToSvg: async () => ({ svg: '<g data-page-height="792"></g>', pageCount: 1 }),
      measureAutoHeight: async () => 700,
      countBodyChars: (s) => s.length,
    },
  };
}

function fakeDeps(over: Partial<GenerateDeps> = {}): GenerateDeps {
  return { settings: okSettings, templateExists: async () => true, startRun: () => workflow(), ...over };
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/resume/generate", {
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

const body = { jdText: "Backend Engineer", jdIsUrl: false, templateId: "t1" };

describe("generateBodySchema", () => {
  it("defaults jdIsUrl to false and trims the JD", () => {
    expect(generateBodySchema.parse({ jdText: "  Go  ", templateId: "t1" })).toEqual({ jdText: "Go", jdIsUrl: false, templateId: "t1" });
  });

  it("allows an empty JD for a refinement and defaults its history to empty", () => {
    const parsed = generateBodySchema.parse({ jdText: "", templateId: "t1", refine: { currentTypstSource: "= A", message: "短" } });
    expect(parsed.refine?.history).toEqual([]);
  });

  it("rejects a history longer than 200 messages", () => {
    const history = Array.from({ length: 201 }, () => ({ role: "user", content: "x" }));
    const refine = { currentTypstSource: "= A", message: "短", history };
    expect(generateBodySchema.safeParse({ ...body, refine }).success).toBe(false);
  });
});

describe("handleGenerate", () => {
  it("answers 403 to a request that is not from this machine and starts nothing", async () => {
    const startRun = vi.fn();
    const res = await handleGenerate(post(body, { host: "evil.example.com" }), fakeDeps({ startRun }));
    expect(res.status).toBe(403);
    expect(startRun).not.toHaveBeenCalled();
  });

  it("rejects an invalid body with 400", async () => {
    const res = await handleGenerate(post({ jdText: "A JD" }), fakeDeps());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual({ code: "INVALID_REQUEST" });
  });

  it("rejects a blank JD with 400 and its code without echoing the submitted values", async () => {
    const res = await handleGenerate(post({ ...body, jdText: "   ", templateId: "secret-template-id" }), fakeDeps());
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ error: { code: "JD_EMPTY" }, issues: ["jdText"] });
    expect(text).not.toContain("secret-template-id");
  });

  it("rejects a body that is not declared as JSON with 415", async () => {
    const res = await handleGenerate(post(body, { "content-type": "text/plain" }), fakeDeps());
    expect(res.status).toBe(415);
  });

  it("answers 400 with the missing settings and starts nothing", async () => {
    const startRun = vi.fn();
    const res = await handleGenerate(post(body), fakeDeps({ settings: { source: async () => ({ LLM_MODEL_FAST: "f" }) }, startRun }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "LLM_CONFIG_INCOMPLETE" }, missing: ["LLM_API_KEY", "LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"],
    });
    expect(startRun).not.toHaveBeenCalled();
  });

  it("answers 404 when the template does not exist", async () => {
    const res = await handleGenerate(post(body), fakeDeps({ templateExists: async () => false }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toEqual({ code: "GENERATE_TEMPLATE_NOT_FOUND" });
  });

  it("streams the run's events and ends with RUN_FINISHED", async () => {
    const startRun: GenerateDeps["startRun"] = ({ subscribers }) => workflow(async () => {
      await subscribers[0].handle({ type: "RUN_STARTED", runId: "r1", seq: 1, ts: "t", data: { plan: "resume-generation" } });
      return succeededRun;
    });
    const res = await handleGenerate(post(body), fakeDeps({ startRun }));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await readEvents(res);
    expect(events.map((e) => e.type)).toEqual(["RUN_STARTED", "RUN_FINISHED"]);
    expect(events.at(-1)?.data).toMatchObject({ status: "succeeded", typstSource: expect.any(String) });
  });

  it("starts the run with the parsed config and flags", async () => {
    const startRun = vi.fn(() => workflow());
    await readEvents(await handleGenerate(post(body), fakeDeps({ startRun })));
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ apiKey: KEY }), flags: expect.any(Object), subscribers: [expect.objectContaining({ name: "sse" })],
    }));
  });

  it("runs a refinement as a single task with the history from the request", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(succeededRun);
    const refine = { currentTypstSource: "= Old", message: "更短一些", history: [{ role: "user", content: "JD" }] };
    const res = await handleGenerate(post({ ...body, refine }), fakeDeps({ startRun: () => ({ ...workflow(), runtime: { runPlan: vi.fn(), runSingleTask } }) }));
    await readEvents(res);
    expect(runSingleTask).toHaveBeenCalledWith("refine-resume",
      { ...body, language: "English", currentTypstSource: "= Old", message: "更短一些", profile }, refine.history);
  });

  it.each([
    ["the zh cookie", { cookie: "locale=zh", "accept-language": "en-US" }, "Chinese"],
    ["the en cookie", { cookie: "locale=en", "accept-language": "zh-CN" }, "English"],
    ["no cookie and a Chinese browser", { "accept-language": "zh-CN,zh;q=0.9" }, "English"],
    ["no cookie", {}, "English"],
  ])("gives a generation the interface language of %s", async (_name, headers, language) => {
    const runPlan = vi.fn().mockResolvedValue(succeededRun);
    const startRun = () => ({ ...workflow(), runtime: { runPlan, runSingleTask: vi.fn() } });
    await readEvents(await handleGenerate(post(body, headers), fakeDeps({ startRun })));
    expect(runPlan).toHaveBeenCalledWith("resume-generation", { ...body, language }, { planningInput: { language }, prepareTaskInput: expect.any(Function) });
  });

  it("gives a refinement the interface language of the request", async () => {
    const runSingleTask = vi.fn().mockResolvedValue(succeededRun);
    const refine = { currentTypstSource: "= Old", message: "shorter" };
    const startRun = () => ({ ...workflow(), runtime: { runPlan: vi.fn(), runSingleTask } });
    await readEvents(await handleGenerate(post({ ...body, refine }, { cookie: "locale=en" }), fakeDeps({ startRun })));
    expect(runSingleTask).toHaveBeenCalledWith("refine-resume", { ...body, language: "English", ...refine, profile }, []);
  });

  it("ends the stream with a failed RUN_FINISHED when the run throws", async () => {
    const startRun = () => workflow(async () => { throw new Error("boom"); });
    const events = await readEvents(await handleGenerate(post(body), fakeDeps({ startRun })));
    expect(events.at(-1)).toMatchObject({ type: "RUN_FINISHED", data: { status: "failed", error: { code: "RUN_CRASHED", params: { detail: "boom" } } } });
  });

  it("ends the stream with a failed RUN_FINISHED when starting the run throws", async () => {
    const startRun = () => { throw new Error("no skills"); };
    const events = await readEvents(await handleGenerate(post(body), fakeDeps({ startRun })));
    expect(events).toMatchObject([{ type: "RUN_FINISHED", data: { status: "failed", error: { code: "RUN_CRASHED", params: { detail: expect.stringContaining("no skills") } } } }]);
  });

  it("never sends the API key to the browser", async () => {
    const startRun = () => workflow(async () => { throw new Error(`401 for key ${KEY}`); });
    const text = await (await handleGenerate(post(body), fakeDeps({ startRun }))).text();
    expect(text).toContain("401");
    expect(text).not.toContain(KEY);
  });
});
