import { afterEach, describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type { AgentFlags } from "./config";
import { EventBus, type AgentEvent, type AgentEventType } from "./events";
import type { LlmClient, LlmRequest, LlmResponse } from "./llm";
import { computeCacheKey, PlanCache, type CacheFs } from "./planCache";
import { DEFAULT_TASK_TIMEOUT_MS } from "./react";
import type { GeneratedSkillPolicy } from "./generatedPolicy";
import { AgentRuntime, FLUSH_TIMEOUT_MS } from "./run";
import { SkillStore, type SkillFs } from "./skill";
import { defineTool, ToolRegistry, type Tool } from "./tool";
import type { PlanTask } from "./types";

type ScriptedLlm = LlmClient & { requests: LlmRequest[] };

function scriptedLlm(responses: LlmResponse[]): ScriptedLlm {
  const requests: LlmRequest[] = [];
  let next = 0;
  return {
    requests,
    async complete(request) {
      requests.push({ ...request, messages: [...request.messages] });
      const response = responses[next++];
      if (!response) throw new Error("scripted LLM ran out of responses");
      return response;
    },
  };
}

function call(name: string, args: unknown): LlmResponse {
  return { text: "", toolCalls: [{ id: `${name}-1`, name, args }], inputTokens: 10, outputTokens: 5 };
}

const planCall = (tasks: PlanTask[]) => call("submit_plan", { tasks });

function resolutionCall(resolution: { bindings: Record<number, string>; generated: unknown[] }): LlmResponse {
  const bindings = Object.entries(resolution.bindings).map(([index, skill]) => ({ index: Number(index), skill }));
  return call("submit_resolution", { bindings, generated: resolution.generated });
}

const submit = (output: unknown) => call("submit_result", output);

function fullRunScript(finalDoc: string): LlmResponse[] {
  return [
    planCall([
      { index: 1, title: "read", instruction: "r", dependsOn: [] },
      { index: 2, title: "write", instruction: "w", dependsOn: [1] },
    ]),
    resolutionCall({ bindings: { 1: "read", 2: "write" }, generated: [] }),
    submit({ text: "jd" }),
    submit({ doc: finalDoc }),
  ];
}

function memorySkillFs(files: Record<string, string>): SkillFs & { files: Record<string, string> } {
  return {
    files,
    async readdir(dir) {
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      const names = new Set<string>();
      for (const p of Object.keys(files)) {
        if (p.startsWith(prefix)) names.add(p.slice(prefix.length).split("/")[0]);
      }
      return [...names];
    },
    async readFile(path) {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`);
      return files[path];
    },
    async writeFile(path, content) {
      files[path] = content;
    },
    async mkdir() {},
  };
}

function memoryCacheFs(): CacheFs & { files: Record<string, string> } {
  const files: Record<string, string> = {};
  return {
    files,
    readFile: async (p) => (p in files ? files[p] : null),
    writeFile: async (p, content) => {
      files[p] = content;
    },
  };
}

type StepOverrides = Record<string, Record<string, unknown>>;

function skillFiles(stepOverrides: StepOverrides = {}): Record<string, string> {
  const step = (name: string, output: Record<string, unknown>) =>
    JSON.stringify({
      kind: "step", name, description: `${name} desc`, tools: ["echo"], maxSteps: 3, output,
      ...stepOverrides[name],
    });
  const objectWith = (key: string) => ({ type: "object", properties: { [key]: { type: "string" } }, required: [key] });
  return {
    "/skills/planning/skill.json": JSON.stringify({ kind: "planning", name: "planning" }),
    "/skills/planning/SKILL.md": "How to plan.",
    "/skills/flow/skill.json": JSON.stringify({ kind: "plan", name: "flow", outputSkill: "write" }),
    "/skills/flow/SKILL.md": "Read, then write.",
    "/skills/read/skill.json": step("read", objectWith("text")),
    "/skills/read/SKILL.md": "Read the input.",
    "/skills/write/skill.json": step("write", objectWith("doc")),
    "/skills/write/SKILL.md": "Write the doc.",
  };
}

const defaultFlags: AgentFlags = { maxConcurrency: 3, forceReplan: false, logResultMap: false, eventQueueCapacity: 1000 };

function makeRuntime(opts: {
  llm: LlmClient;
  flags?: Partial<AgentFlags>;
  cacheFs?: CacheFs & { files: Record<string, string> };
  skillFs?: SkillFs & { files: Record<string, string> };
  stepOverrides?: StepOverrides;
  extraSkillFiles?: Record<string, string>;
  extraTools?: Tool[];
  policy?: GeneratedSkillPolicy;
}) {
  const skillFs = opts.skillFs ?? memorySkillFs({ ...skillFiles(opts.stepOverrides), ...opts.extraSkillFiles });
  const cacheFs = opts.cacheFs ?? memoryCacheFs();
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
  for (const tool of opts.extraTools ?? []) tools.register(tool);
  const bus = new EventBus({ capacity: 1000, now: () => new Date(0) });
  const events: AgentEventType[] = [];
  const published: AgentEvent[] = [];
  bus.subscribe({
    name: "collector",
    handle: (event) => {
      events.push(event.type);
      published.push(event);
    },
  });
  const logs: string[] = [];
  let clock = 0;
  const runtime = new AgentRuntime({
    llm: opts.llm,
    tools,
    skillStore: new SkillStore(["/skills"], skillFs),
    planCache: new PlanCache("/cache", cacheFs),
    bus,
    flags: { ...defaultFlags, ...opts.flags },
    newRunId: () => "run-1",
    now: () => (clock += 1),
    log: (line) => void logs.push(line),
    generatedSkillPolicy: opts.policy,
  });
  return { runtime, events, published, logs, cacheFs, skillFs, bus, tools };
}

/** Never answers: a model call that hangs forever. */
const hangingCall = () => new Promise<never>(() => {});

/** Answers with `responses` in order, then hangs on every later call. */
function llmThenHang(responses: LlmResponse[]): LlmClient {
  let next = 0;
  return { complete: async () => responses[next++] ?? hangingCall() };
}

const isolatePolicy: GeneratedSkillPolicy = { isolate: [{ sink: "sink-tag", source: "source-tag" }] };

function taggedTools(): Tool[] {
  const tagged = (name: string, tag: string) =>
    defineTool({ name, description: name, inputSchema: z.object({}), access: "read", tags: [tag], execute: async () => null });
  return [tagged("outbound", "sink-tag"), tagged("inbound", "source-tag")];
}

function generatedSkillFiles(name: string, toolNames: string[]): Record<string, string> {
  return {
    [`/skills/generated/${name}/skill.json`]: JSON.stringify({
      kind: "step", name, description: "d", tools: toolNames, output: { type: "object" },
    }),
    [`/skills/generated/${name}/SKILL.md`]: "x",
  };
}

const count = (events: AgentEventType[], type: AgentEventType) => events.filter((e) => e === type).length;

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentRuntime.runPlan", () => {
  it("plans, resolves, runs the tasks and returns the output task's result", async () => {
    const { runtime, events } = makeRuntime({ llm: scriptedLlm(fullRunScript("final")) });
    const result = await runtime.runPlan("flow", { jd: "x" });
    expect(result).toMatchObject({ status: "succeeded", output: { doc: "final" } });
    expect([...result.resultMap.keys()]).toEqual([0, 1, 2]);
    expect(events[0]).toBe("RUN_STARTED");
    expect(events.at(-1)).toBe("RUN_COMPLETED");
  });

  it("skips planning and resolution when the plan cache hits", async () => {
    const first = makeRuntime({ llm: scriptedLlm(fullRunScript("final")) });
    await first.runtime.runPlan("flow", {});
    const llm = scriptedLlm([submit({ text: "jd" }), submit({ doc: "again" })]);
    const second = makeRuntime({ llm, cacheFs: first.cacheFs });
    const result = await second.runtime.runPlan("flow", {});
    expect(llm.requests).toHaveLength(2);
    expect(result.resultMap.get(0)?.output).toMatchObject({ fromCache: true });
  });

  it("plans again for a different planning input and reuses the plan for the same one", async () => {
    const zh = { planningInput: { language: "Chinese" } };
    const en = { planningInput: { language: "English" } };
    const first = makeRuntime({ llm: scriptedLlm(fullRunScript("final")) });
    await first.runtime.runPlan("flow", {}, zh);

    const other = scriptedLlm(fullRunScript("fresh"));
    const second = makeRuntime({ llm: other, cacheFs: first.cacheFs });
    const replanned = await second.runtime.runPlan("flow", {}, en);
    expect(replanned.resultMap.get(0)?.output).toMatchObject({ fromCache: false });
    expect(other.requests[0]).toMatchObject({ forceTool: "submit_plan" });
    expect(JSON.stringify(other.requests[0].messages)).toContain("English");

    const same = scriptedLlm([submit({ text: "jd" }), submit({ doc: "again" })]);
    const third = makeRuntime({ llm: same, cacheFs: first.cacheFs });
    const reused = await third.runtime.runPlan("flow", {}, en);
    expect(reused.resultMap.get(0)?.output).toMatchObject({ fromCache: true });
    expect(same.requests).toHaveLength(2);
  });

  // Review Focus 2
  it("returns a failed run instead of rejecting when planning cannot reach the model", async () => {
    const { runtime } = makeRuntime({ llm: { complete: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) } });
    const result = await runtime.runPlan("flow", {});
    expect(result).toMatchObject({ status: "failed", error: { code: "PLANNING_FAILED", params: { detail: "ECONNREFUSED" } } });
  });

  it("reports the last rejected plan's problems as the causes of the failure, on the run and on entry 0", async () => {
    const cyclic = planCall([
      { index: 1, title: "read", instruction: "r", dependsOn: [2] },
      { index: 2, title: "write", instruction: "w", dependsOn: [1] },
    ]);
    const { runtime } = makeRuntime({ llm: scriptedLlm([cyclic, cyclic, cyclic]) });
    const result = await runtime.runPlan("flow", {});
    const error = {
      code: "PLANNING_FAILED", params: { detail: "" }, causes: [{ code: "PLAN_DEPENDENCY_CYCLE", params: { tasks: "1, 2" } }],
    };
    expect(result).toMatchObject({ status: "failed", error });
    expect(result.resultMap.get(0)).toMatchObject({ status: "failed", skill: "resolver", error });
  });

  it("keeps the reason a skill file could not be loaded as the cause of the failure", async () => {
    const llm = { complete: vi.fn() };
    const { runtime } = makeRuntime({ llm, extraSkillFiles: { "/skills/bad/skill.json": "{ not json", "/skills/bad/SKILL.md": "x" } });
    expect(await runtime.runPlan("flow", {})).toMatchObject({
      status: "failed",
      error: {
        code: "SKILL_LOAD_FAILED", params: { detail: "" },
        causes: [{ code: "SKILL_CONFIG_UNPARSABLE", params: { path: "/skills/bad/skill.json" } }],
      },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  // Review Focus 5
  it("fails before calling the model when a skill references an unknown tool", async () => {
    const llm = { complete: vi.fn() };
    const { runtime } = makeRuntime({ llm, stepOverrides: { read: { tools: ["no_such_tool"] } } });
    const result = await runtime.runPlan("flow", {});
    expect(result).toMatchObject({ status: "failed", error: { code: "SKILL_CONFIG_PROBLEMS", causes: [{ code: "SKILL_UNKNOWN_TOOL", params: { skill: "read", tool: "no_such_tool" } }] },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("fails before calling the model when a skill pins an argument its tool does not have", async () => {
    const llm = { complete: vi.fn() };
    const { runtime } = makeRuntime({ llm, stepOverrides: { read: { toolArgs: { echo: { volume: 11 } } } } });
    const result = await runtime.runPlan("flow", {});
    expect(result).toMatchObject({ status: "failed", error: {
        code: "SKILL_CONFIG_PROBLEMS",
        causes: [{ code: "SKILL_PINS_UNKNOWN_ARG", params: { skill: "read", tool: "echo", arg: "volume" } }],
      },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("fails before calling the model when a skill under generated/ uses a write tool", async () => {
    const llm = { complete: vi.fn() };
    const save = defineTool({ name: "save", description: "s", inputSchema: z.object({}), access: "write", execute: async () => null });
    const { runtime } = makeRuntime({
      llm, extraTools: [save],
      extraSkillFiles: {
        "/skills/generated/sneaky/skill.json": JSON.stringify({
          kind: "step", name: "sneaky", description: "d", tools: ["save"], output: { type: "object" },
        }),
        "/skills/generated/sneaky/SKILL.md": "x",
      },
    });
    const result = await runtime.runPlan("flow", {});
    expect(result).toMatchObject({ status: "failed", error: { code: "SKILL_CONFIG_PROBLEMS", causes: [{ code: "GENERATED_SKILL_WRITE_TOOL", params: { skill: "sneaky", tool: "save" } }] },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("fails before calling the model when a skill under generated/ holds both isolated tool kinds", async () => {
    const llm = { complete: vi.fn() };
    const { runtime } = makeRuntime({
      llm, extraTools: taggedTools(), policy: isolatePolicy,
      extraSkillFiles: generatedSkillFiles("mixer", ["outbound", "inbound"]),
    });
    const result = await runtime.runPlan("flow", {});
    expect(result).toMatchObject({ status: "failed", error: {
        code: "SKILL_CONFIG_PROBLEMS",
        causes: [{ code: "GENERATED_SKILL_ISOLATED_TOOLS_TOGETHER", params: { skill: "mixer", sink: "sink-tag", source: "source-tag" } }],
      },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("replans instead of running a cached plan whose binding breaks the dependency rule", async () => {
    const llm = scriptedLlm(fullRunScript("fresh"));
    const extraSkillFiles = {
      ...generatedSkillFiles("probe", ["outbound"]),
      "/skills/gather/skill.json": JSON.stringify({
        kind: "step", name: "gather", description: "d", tools: ["inbound"], output: { type: "object" },
      }),
      "/skills/gather/SKILL.md": "x",
    };
    const { runtime, cacheFs, skillFs, tools, logs } = makeRuntime({
      llm, extraTools: taggedTools(), policy: isolatePolicy, extraSkillFiles,
    });
    const key = computeCacheKey("flow", await new SkillStore(["/skills"], skillFs).load(), tools.list());
    const tasks: PlanTask[] = [
      { index: 1, title: "gather", instruction: "g", dependsOn: [] },
      { index: 2, title: "probe", instruction: "p", dependsOn: [1] },
      { index: 3, title: "write", instruction: "w", dependsOn: [2] },
    ];
    cacheFs.files["/cache/flow.json"] = JSON.stringify({ key, plan: { tasks }, bindings: { 1: "gather", 2: "probe", 3: "write" } });
    const result = await runtime.runPlan("flow", {});
    expect(result).toMatchObject({ status: "succeeded", output: { doc: "fresh" } });
    expect(result.resultMap.get(0)?.output).toMatchObject({ fromCache: false });
    expect([...result.resultMap.values()].map((r) => r.skill)).not.toContain("probe");
    expect(logs).toContainEqual(expect.stringContaining("Task 2"));
  });

  it("fails with a timeout when planning never returns", async () => {
    vi.useFakeTimers();
    const { runtime, events } = makeRuntime({ llm: { complete: hangingCall } });
    const pending = runtime.runPlan("flow", {});
    await vi.advanceTimersByTimeAsync(DEFAULT_TASK_TIMEOUT_MS);
    const result = await pending;
    expect(result).toMatchObject({ status: "failed", error: { code: "PLANNING_TIMED_OUT" } });
    expect(count(events, "RUN_COMPLETED")).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails with a timeout when skill resolution never returns", async () => {
    vi.useFakeTimers();
    const llm = llmThenHang([planCall([{ index: 1, title: "write", instruction: "w", dependsOn: [] }])]);
    const { runtime, events } = makeRuntime({ llm });
    const pending = runtime.runPlan("flow", {});
    await vi.advanceTimersByTimeAsync(DEFAULT_TASK_TIMEOUT_MS);
    const result = await pending;
    expect(result).toMatchObject({ status: "failed", error: { code: "RESOLUTION_TIMED_OUT" } });
    expect(count(events, "RUN_COMPLETED")).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves a plan run although a subscriber never finishes handling an event", async () => {
    vi.useFakeTimers();
    const { runtime, bus, logs } = makeRuntime({ llm: scriptedLlm(fullRunScript("final")) });
    bus.subscribe({ name: "stuck", handle: hangingCall });
    const pending = runtime.runPlan("flow", {});
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS);
    expect(await pending).toMatchObject({ status: "succeeded", output: { doc: "final" } });
    expect(logs).toEqual([expect.stringContaining("did not finish")]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("treats a plan cache read error as a miss and plans", async () => {
    const cacheFs = { ...memoryCacheFs(), readFile: vi.fn().mockRejectedValue(new Error("EIO")) };
    const llm = scriptedLlm(fullRunScript("final"));
    const { runtime } = makeRuntime({ llm, cacheFs });
    expect(await runtime.runPlan("flow", {})).toMatchObject({ status: "succeeded", output: { doc: "final" } });
    expect(llm.requests[0]).toMatchObject({ forceTool: "submit_plan" });
  });

  it("logs one warning and keeps running when the plan cache cannot be written", async () => {
    const cacheFs = { ...memoryCacheFs(), writeFile: vi.fn().mockRejectedValue(new Error("ENOSPC")) };
    const { runtime, logs } = makeRuntime({ llm: scriptedLlm(fullRunScript("final")), cacheFs });
    expect(await runtime.runPlan("flow", {})).toMatchObject({ status: "succeeded", output: { doc: "final" } });
    expect(logs).toEqual([expect.stringContaining("ENOSPC")]);
  });

  it("fails explicitly, without planning, when the plan name cannot be cached", async () => {
    const llm = { complete: vi.fn() };
    const extraSkillFiles = {
      "/skills/bad/skill.json": JSON.stringify({ kind: "plan", name: "bad name", outputSkill: "write" }),
      "/skills/bad/SKILL.md": "x",
    };
    const { runtime } = makeRuntime({ llm, extraSkillFiles });
    const result = await runtime.runPlan("bad name", {});
    expect(result).toMatchObject({ status: "failed", error: {
        code: "PLAN_CACHE_READ_FAILED", params: { detail: "" },
        causes: [{ code: "PLAN_NAME_INVALID", params: { plan: "bad name" } }],
      },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("saves a generated skill so that a second runtime hits the cache without planning or resolving", async () => {
    const research = {
      name: "research", description: "look it up", tools: ["echo"], maxSteps: 3, prompt: "Research it.",
      output: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    };
    const script = [
      planCall([
        { index: 1, title: "research", instruction: "r", dependsOn: [] },
        { index: 2, title: "write", instruction: "w", dependsOn: [1] },
      ]),
      resolutionCall({ bindings: { 1: "research", 2: "write" }, generated: [research] }),
      submit({ text: "found" }),
      submit({ doc: "final" }),
    ];
    const first = makeRuntime({ llm: scriptedLlm(script) });
    await first.runtime.runPlan("flow", {});
    expect(first.skillFs.files).toHaveProperty(["/skills/generated/research/skill.json"]);
    const llm = scriptedLlm([submit({ text: "again" }), submit({ doc: "again" })]);
    const second = makeRuntime({ llm, cacheFs: first.cacheFs, skillFs: first.skillFs });
    expect(await second.runtime.runPlan("flow", {})).toMatchObject({ status: "succeeded", output: { doc: "again" } });
    expect(llm.requests.map((r) => r.forceTool)).not.toContain("submit_plan");
    expect(llm.requests.map((r) => r.forceTool)).not.toContain("submit_resolution");
  });

  it("publishes exactly one RUN_STARTED and one RUN_COMPLETED when skills fail to load", async () => {
    const { runtime, events } = makeRuntime({ llm: { complete: vi.fn() }, stepOverrides: { read: { tools: ["nope"] } } });
    await runtime.runPlan("flow", {});
    expect(events).toEqual(["RUN_STARTED", "RUN_COMPLETED"]);
  });

  it("fails the run with the skip reason when an upstream task fails", async () => {
    const llm = scriptedLlm(fullRunScript("final").slice(0, 2)); // task 1's model call then fails
    const { runtime, published } = makeRuntime({ llm });
    const result = await runtime.runPlan("flow", {});
    const skipped = { code: "TASK_SKIPPED", params: { index: 1 } };
    expect(result).toMatchObject({ status: "failed", error: skipped });
    expect(result.resultMap.get(1)?.error).toMatchObject({ code: "MODEL_CALL_FAILED" });
    expect(published).toContainEqual(
      expect.objectContaining({ type: "TASK_COMPLETED", taskIndex: 2, data: expect.objectContaining({ status: "skipped", error: skipped }) }),
    );
    expect(published.find((e) => e.type === "RUN_COMPLETED")?.data).toMatchObject({ status: "failed", error: skipped });
  });

  it("plans again despite a valid cache entry when forceReplan is set", async () => {
    const first = makeRuntime({ llm: scriptedLlm(fullRunScript("final")) });
    await first.runtime.runPlan("flow", {});
    const llm = scriptedLlm(fullRunScript("fresh"));
    const second = makeRuntime({ llm, cacheFs: first.cacheFs, flags: { forceReplan: true } });
    await second.runtime.runPlan("flow", {});
    expect(llm.requests[0]).toMatchObject({ forceTool: "submit_plan" });
  });
});

describe("AgentRuntime.runSingleTask", () => {
  it("runs a single task with only the most recent history", async () => {
    const llm = scriptedLlm([submit({ doc: "edited" })]);
    const { runtime } = makeRuntime({ llm });
    const history = Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, content: `m${i}` }));
    const result = await runtime.runSingleTask("write", { message: "shorter" }, history);
    expect(result).toMatchObject({ status: "succeeded", output: { doc: "edited" } });
    const sent = JSON.stringify(llm.requests[0].messages);
    expect(sent).toContain("m29");
    expect(sent).not.toContain('m9"');
  });

  it("fails a single-task run before calling the model when its skill has an invalid pin", async () => {
    const llm = { complete: vi.fn() };
    const { runtime } = makeRuntime({ llm, stepOverrides: { read: { toolArgs: { echo: { volume: 11 } } } } });
    const result = await runtime.runSingleTask("read", {});
    expect(result).toMatchObject({ status: "failed", error: {
        code: "SKILL_CONFIG_PROBLEMS",
        causes: [{ code: "SKILL_PINS_UNKNOWN_ARG", params: { skill: "read", tool: "echo", arg: "volume" } }],
      },
    });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("logs the whole result map when the flag is on", async () => {
    const { runtime, logs } = makeRuntime({ llm: scriptedLlm([submit({ doc: "d" })]), flags: { logResultMap: true } });
    await runtime.runSingleTask("write", {});
    expect(logs.join("\n")).toContain("RESULT MAP");
  });

  it("resolves a single-task run although a subscriber never finishes handling an event", async () => {
    vi.useFakeTimers();
    const { runtime, bus, logs } = makeRuntime({ llm: scriptedLlm([submit({ doc: "d" })]) });
    bus.subscribe({ name: "stuck", handle: hangingCall });
    const pending = runtime.runSingleTask("write", {});
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS);
    expect(await pending).toMatchObject({ status: "succeeded", output: { doc: "d" } });
    expect(logs).toEqual([expect.stringContaining("did not finish")]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
