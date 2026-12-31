import { afterEach, describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { AppError, errorInfo } from "../errors";
import { EventBus, type AgentEvent, type AgentEventType } from "./events";
import type { ToolHook } from "./hooks";
import type { LlmClient, LlmRequest, LlmResponse, LlmToolCall } from "./llm";
import { runTask, type TaskEnv, type TaskRequest } from "./react";
import type { StepSkill } from "./skill";
import { defineTool, ToolRegistry } from "./tool";

type ScriptedLlm = LlmClient & { requests: LlmRequest[] };

function scriptedLlm(responses: LlmResponse[]): ScriptedLlm {
  const requests: LlmRequest[] = [];
  let next = 0;
  return {
    requests,
    async complete(request) {
      // Snapshot: the runner keeps appending to the same message array.
      requests.push({ ...request, messages: [...request.messages] });
      const response = responses[next++];
      if (!response) throw new Error("scripted LLM ran out of responses");
      return response;
    },
  };
}

function toolCall(name: string, args: unknown, id = "c1"): LlmToolCall {
  return { id, name, args };
}

function res({ text = "", toolCalls = [] }: { text?: string; toolCalls?: LlmToolCall[] }): LlmResponse {
  return { text, toolCalls, inputTokens: 10, outputTokens: 5 };
}

type EnvOptions = {
  extraTool?: { name: string; execute: (...args: unknown[]) => unknown; inputSchema?: z.ZodType };
  extraHooks?: ToolHook[];
  timeoutMs?: number;
};

function makeEnv(
  llm: LlmClient,
  opts: EnvOptions = {},
): { env: TaskEnv; events: AgentEventType[]; published: AgentEvent[] } {
  const tools = new ToolRegistry();
  tools.register(
    defineTool({
      name: "echo",
      description: "Echo the text back.",
      inputSchema: z.object({ text: z.string() }),
      access: "read",
      execute: async ({ text }) => ({ echoed: text }),
    }),
  );
  if (opts.extraTool) {
    const { name, execute, inputSchema = z.unknown() } = opts.extraTool;
    tools.register(
      defineTool({ name, description: name, inputSchema, access: "write", execute: async (a, ctx) => execute(a, ctx) }),
    );
  }
  const bus = new EventBus({ capacity: 1000 });
  const events: AgentEventType[] = [];
  const published: AgentEvent[] = [];
  bus.subscribe({
    name: "collector",
    handle: (event) => {
      events.push(event.type);
      published.push(event);
    },
  });
  return { env: { llm, tools, bus, extraHooks: opts.extraHooks, timeoutMs: opts.timeoutMs }, events, published };
}

function makeRequest(overrides: Partial<TaskRequest> = {}): TaskRequest {
  const skill: StepSkill = {
    kind: "step",
    name: "lookup",
    description: "Look something up.",
    tools: ["echo"],
    modelTier: "standard",
    maxSteps: 3,
    output: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
    references: [],
    generated: false,
    prompt: "",
  };
  return {
    runId: "run-1",
    taskIndex: 1,
    title: "Look it up",
    skill,
    guidance: "You are a test agent.",
    instruction: "Find the answer.",
    input: { q: "x" },
    deps: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("runTask", () => {
  it("offers only referenced knowledge and reads it only when requested", async () => {
    const readStyle = vi.fn().mockResolvedValue("Specific writing advice.");
    const readOther = vi.fn().mockResolvedValue("Unrelated advice.");
    const base = makeRequest();
    const request: TaskRequest = {
      ...base,
      skill: { ...base.skill, references: ["style"] },
      knowledge: new Map([
        ["style", { kind: "knowledge", name: "style", description: "Writing style", readPrompt: readStyle }],
        ["other", { kind: "knowledge", name: "other", description: "Unrelated guide", readPrompt: readOther }],
      ]),
    };
    const submit = res({ toolCalls: [toolCall("submit_result", { answer: "ok" })] });
    const withoutRead = scriptedLlm([submit]);
    expect((await runTask(request, makeEnv(withoutRead).env)).status).toBe("succeeded");
    expect(readStyle).not.toHaveBeenCalled();
    expect(JSON.stringify(withoutRead.requests[0])).toContain("Writing style");
    expect(JSON.stringify(withoutRead.requests[0])).not.toMatch(/Specific writing advice|Unrelated guide/);

    const withRead = scriptedLlm([
      res({ toolCalls: [toolCall("read_knowledge", { names: ["style"] })] }),
      submit,
    ]);
    expect((await runTask(request, makeEnv(withRead).env)).status).toBe("succeeded");
    expect(withRead.requests[1].messages.at(-1)).toMatchObject({ role: "tool", content: "## style\nSpecific writing advice." });
    expect(readStyle).toHaveBeenCalledOnce();

    const inline = scriptedLlm([submit]);
    const withInlineGuides = { ...request, skill: { ...request.skill, inlineKnowledge: true } };
    expect((await runTask(withInlineGuides, makeEnv(inline).env)).status).toBe("succeeded");
    expect(inline.requests[0].messages[1].content).toContain("## style\nSpecific writing advice.");
    expect(inline.requests[0].tools?.map((tool) => tool.name)).not.toContain("read_knowledge");
    expect(readStyle).toHaveBeenCalledTimes(2);
    expect(readOther).not.toHaveBeenCalled();
  });

  it("runs a tool, then succeeds when a valid result is submitted", async () => {
    const llm = scriptedLlm([
      res({ text: "look it up", toolCalls: [toolCall("echo", { text: "a" })] }),
      res({ toolCalls: [toolCall("submit_result", { answer: "a" })] }),
    ]);
    const { env, events } = makeEnv(llm);
    const result = await runTask(makeRequest(), env);
    await env.bus.flush();
    expect(result).toMatchObject({ status: "succeeded", output: { answer: "a" }, steps: 2 });
    expect(events).toEqual(["TASK_STARTED", "AGENT_THINKING", "TOOL_INVOKED", "TOOL_OBSERVATION", "TASK_COMPLETED"]);
    const [first, second] = llm.requests;
    expect(first.messages[0].content).not.toContain("You are a test agent.");
    expect(first.messages[1]).toMatchObject({ role: "user", content: expect.stringContaining("You are a test agent.") });
    expect(second.messages.filter((message) => message.content.includes("You are a test agent."))).toEqual([first.messages[1]]);

  });

  it("refuses a tool outside the skill whitelist and lets the task continue", async () => {
    const forbidden = vi.fn();
    const llm = scriptedLlm([
      res({ toolCalls: [toolCall("write_db", {})] }),
      res({ toolCalls: [toolCall("submit_result", { answer: "ok" })] }),
    ]);
    const { env } = makeEnv(llm, { extraTool: { name: "write_db", execute: forbidden } });
    const result = await runTask(makeRequest(), env);
    expect(forbidden).not.toHaveBeenCalled();
    expect(result.status).toBe("succeeded");
    expect(llm.requests[1].messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("write_db") });
  });

  it("gives one forced submit_result turn when steps run out", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [toolCall("echo", { text: "1" })] }),
      res({ toolCalls: [toolCall("echo", { text: "2" })] }),
      res({ toolCalls: [toolCall("echo", { text: "3" })] }),
      res({ toolCalls: [toolCall("submit_result", { answer: "best so far" })] }),
    ]);
    const { env } = makeEnv(llm);
    const result = await runTask(makeRequest(), env);
    expect(result).toMatchObject({ status: "succeeded", output: { answer: "best so far" } });
    expect(llm.requests[3]).toMatchObject({ forceTool: "submit_result" });
    expect(llm.requests[3].tools.map((t) => t.name)).toEqual(["submit_result"]);
  });

  it("fails when the forced submission is still invalid", async () => {
    const bad = res({ toolCalls: [toolCall("submit_result", { answer: 42 })] });
    const { env } = makeEnv(scriptedLlm([bad, bad, bad, bad]));
    expect(await runTask(makeRequest(), env)).toMatchObject({ status: "failed", error: { code: "TASK_STEPS_EXHAUSTED" } });
  });

  // Review Focus 1
  it("returns malformed tool arguments to the model as an error observation", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [{ id: "c1", name: "echo", args: undefined, argsError: errorInfo("TOOL_ARGUMENTS_NOT_JSON", { detail: "Unexpected token" }) }] }),
      res({ toolCalls: [toolCall("submit_result", { answer: "ok" })] }),
    ]);
    const { env } = makeEnv(llm);
    expect((await runTask(makeRequest(), env)).status).toBe("succeeded");
    expect(llm.requests[1].messages.at(-1)).toMatchObject({ role: "tool", content: "The tool arguments are not valid JSON: Unexpected token" });
  });

  // Review Focus 2
  it("fails the task without rejecting when the model call throws", async () => {
    const llm = { complete: vi.fn().mockRejectedValue(new Error("401 invalid key")) };
    const { env } = makeEnv(llm);
    expect(await runTask(makeRequest(), env)).toMatchObject({
      status: "failed", error: { code: "MODEL_CALL_FAILED", params: { detail: "401 invalid key" } },
    });
  });

  it("keeps a coded model error as the cause of the failure", async () => {
    const llm = { complete: vi.fn().mockRejectedValue(new AppError("MODEL_REPLY_UNRECOGNIZED")) };
    const { env, published } = makeEnv(llm);
    const error = { code: "MODEL_CALL_FAILED", params: { detail: "" }, causes: [{ code: "MODEL_REPLY_UNRECOGNIZED" }] };
    expect((await runTask(makeRequest(), env)).error).toEqual(error);
    await env.bus.flush();
    expect(published.find((e) => e.type === "TASK_COMPLETED")?.data).toMatchObject({ status: "failed", error });
  });

  // Review Focus 3
  it("fails the task when the model call never returns", async () => {
    vi.useFakeTimers();
    const llm = { complete: () => new Promise<never>(() => {}) };
    const { env } = makeEnv(llm, { timeoutMs: 20 });
    const pending = runTask(makeRequest(), env);
    await vi.advanceTimersByTimeAsync(20);
    expect(await pending).toMatchObject({ status: "failed", error: { code: "TASK_TIMED_OUT" } });
  });

  // Controller ruling (c)
  it("publishes nothing and runs no tools once the task has timed out", async () => {
    vi.useFakeTimers();
    let release: (response: LlmResponse) => void = () => {};
    const llm = { complete: vi.fn(() => new Promise<LlmResponse>((resolve) => (release = resolve))) };
    const probe = vi.fn();
    const { env, events } = makeEnv(llm, { timeoutMs: 20, extraTool: { name: "probe", execute: probe } });
    const base = makeRequest();
    const pending = runTask({ ...base, skill: { ...base.skill, tools: ["echo", "probe"] } }, env);
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    release(res({ text: "late", toolCalls: [toolCall("probe", {})] }));
    await vi.advanceTimersByTimeAsync(0);
    await env.bus.flush();
    expect(probe).not.toHaveBeenCalled();
    expect(events).toEqual(["TASK_STARTED", "TASK_COMPLETED"]);
    expect(llm.complete).toHaveBeenCalledTimes(1);
  });

  // Controller ruling (b)
  it("publishes TASK_COMPLETED exactly once when the task fails", async () => {
    const llm = { complete: vi.fn().mockRejectedValue(new Error("boom")) };
    const { env, events } = makeEnv(llm);
    await runTask(makeRequest(), env);
    await env.bus.flush();
    expect(events).toEqual(["TASK_STARTED", "TASK_COMPLETED"]);
  });

  // Controller ruling (a)
  it("turns a throwing hook into an error observation and continues", async () => {
    const throwing: ToolHook = {
      name: "throwing",
      after() {
        throw new Error("hook exploded");
      },
    };
    const llm = scriptedLlm([
      res({ toolCalls: [toolCall("echo", { text: "a" })] }),
      res({ toolCalls: [toolCall("submit_result", { answer: "ok" })] }),
    ]);
    const { env } = makeEnv(llm, { extraHooks: [throwing] });
    expect((await runTask(makeRequest(), env)).status).toBe("succeeded");
    expect(llm.requests[1].messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("hook exploded") });
  });

  // Controller ruling (a)
  it("fails without rejecting when the skill output schema is invalid", async () => {
    const { env } = makeEnv(scriptedLlm([]));
    const request = makeRequest();
    const result = await runTask({ ...request, skill: { ...request.skill, output: { type: "nonsense" } } }, env);
    expect(result).toMatchObject({ status: "failed", error: { code: "TASK_CRASHED", params: { detail: expect.stringContaining("nonsense") } },
    });
  });

  // Controller ruling (d)
  it("answers every tool call in an assistant message with one tool message", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [toolCall("echo", { text: "a" }, "c1"), toolCall("write_db", {}, "c2")] }),
      res({ toolCalls: [toolCall("submit_result", { answer: "ok" })] }),
    ]);
    const { env } = makeEnv(llm);
    await runTask(makeRequest(), env);
    expect(llm.requests[1].messages.slice(-3)).toMatchObject([
      { role: "assistant", toolCalls: [{ id: "c1" }, { id: "c2" }] },
      { role: "tool", toolCallId: "c1" },
      { role: "tool", toolCallId: "c2" },
    ]);
  });

  it("puts a succeeded task's output on its TASK_COMPLETED event", async () => {
    const { env, published } = makeEnv(scriptedLlm([res({ toolCalls: [toolCall("submit_result", { answer: "a" })] })]));
    await runTask(makeRequest(), env);
    await env.bus.flush();
    expect(published.find((e) => e.type === "TASK_COMPLETED")?.data).toMatchObject({ output: { answer: "a" } });
  });

  it("puts no output on a failed task's TASK_COMPLETED event", async () => {
    const { env, published } = makeEnv({ complete: vi.fn().mockRejectedValue(new Error("boom")) });
    await runTask(makeRequest(), env);
    await env.bus.flush();
    expect(published.find((e) => e.type === "TASK_COMPLETED")?.data).not.toHaveProperty("output");
  });
});

describe("runTask with pinned tool arguments", () => {
  const search = {
    name: "search",
    inputSchema: z.object({ query: z.string(), columns: z.array(z.enum(["a", "b", "c"])).min(1) }),
    execute: vi.fn(async (args: unknown) => args),
  };
  const pinned: StepSkill = {
    ...makeRequest().skill, output: { type: "object" }, tools: ["search"], toolArgs: { search: { columns: ["a"] } },
  };

  afterEach(() => {
    search.execute.mockClear();
  });

  it("does not show pinned parameters to the model", async () => {
    const llm = scriptedLlm([res({ toolCalls: [toolCall("submit_result", {})] })]);
    await runTask(makeRequest({ skill: pinned }), makeEnv(llm, { extraTool: search }).env);
    const offered = llm.requests[0].tools.find((t) => t.name === "search")!;
    expect(Object.keys(offered.parameters.properties as object)).toEqual(["query"]);
  });

  it("runs the tool with the pinned value even when the model sends another", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [toolCall("search", { query: "x", columns: ["c"] })] }),
      res({ toolCalls: [toolCall("submit_result", {})] }),
    ]);
    await runTask(makeRequest({ skill: pinned }), makeEnv(llm, { extraTool: search }).env);
    expect(search.execute).toHaveBeenCalledWith({ query: "x", columns: ["a"] }, expect.anything());
  });

  it("publishes the merged arguments on TOOL_INVOKED", async () => {
    const llm = scriptedLlm([
      res({ toolCalls: [toolCall("search", { query: "x" })] }),
      res({ toolCalls: [toolCall("submit_result", {})] }),
    ]);
    const { env, published } = makeEnv(llm, { extraTool: search });
    await runTask(makeRequest({ skill: pinned }), env);
    await env.bus.flush();
    expect(published.find((e) => e.type === "TOOL_INVOKED")?.data.args).toEqual({ query: "x", columns: ["a"] });
  });
});
