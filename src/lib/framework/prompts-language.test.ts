// Guard: with English skills and inputs, nothing the framework itself writes to the model may be Chinese.
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { errorInfo } from "../errors";
import { EventBus } from "./events";
import type { LlmClient, LlmRequest, LlmResponse, LlmToolCall } from "./llm";
import { PlanCache, type CacheFs } from "./planCache";
import { AgentRuntime } from "./run";
import { SkillStore, type SkillFs } from "./skill";
import { defineTool, ToolRegistry } from "./tool";

const CJK = /[一-鿿]/;

function scriptedLlm(responses: LlmResponse[]): LlmClient & { requests: LlmRequest[] } {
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

let callId = 0;
function tc(name: string, args: unknown): LlmToolCall {
  callId += 1;
  return { id: `c${callId}`, name, args };
}
function res(toolCalls: LlmToolCall[], text = "Working on it."): LlmResponse {
  return { text, toolCalls, inputTokens: 1, outputTokens: 1 };
}

function memorySkillFs(files: Record<string, string>): SkillFs {
  return {
    async readdir(dir) {
      const prefix = `${dir}/`;
      return [...new Set(Object.keys(files).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]))];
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

function memoryCacheFs(): CacheFs {
  const files: Record<string, string> = {};
  return { readFile: async (p) => files[p] ?? null, writeFile: async (p, c) => void (files[p] = c) };
}

const docOutput = { type: "object", properties: { doc: { type: "string" } }, required: ["doc"], additionalProperties: false };
const notesOutput = { type: "object", properties: { notes: { type: "string" } }, required: ["notes"], additionalProperties: false };

const skillFiles: Record<string, string> = {
  "/skills/planning/skill.json": JSON.stringify({ kind: "planning", name: "planning" }),
  "/skills/planning/SKILL.md": "Split the workflow into small tasks.",
  "/skills/flow/skill.json": JSON.stringify({ kind: "plan", name: "flow", outputSkill: "write" }),
  "/skills/flow/SKILL.md": "Gather notes, then write the document.",
  "/skills/style/skill.json": JSON.stringify({ kind: "knowledge", name: "style", description: "Writing style." }),
  "/skills/style/SKILL.md": "Write short sentences.",
  "/skills/write/skill.json": JSON.stringify({
    kind: "step", name: "write", description: "Write the document.", tools: [], maxSteps: 2, output: docOutput,
    references: ["style"],
  }),
  "/skills/write/SKILL.md": "Write the document from the notes.",
};

function tools(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(defineTool({
    name: "big", description: "Return a long text.", inputSchema: z.object({ size: z.number().int() }),
    access: "read", tags: ["network"], execute: async ({ size }) => "x".repeat(size),
  }));
  registry.register(defineTool({
    name: "boom", description: "Always fails.", inputSchema: z.object({}), access: "read",
    execute: async () => {
      throw new Error("disk unavailable");
    },
  }));
  registry.register(defineTool({
    name: "secret", description: "Read private data.", inputSchema: z.object({}), access: "read",
    tags: ["personal-data"], execute: async () => "private",
  }));
  return registry;
}

const tasks = (cyclic: boolean) => [
  { index: 1, title: "gather", instruction: "Gather notes.", dependsOn: cyclic ? [2] : [] },
  { index: 2, title: "write", instruction: "Write the document.", dependsOn: [1] },
];

const generated = (overrides: Record<string, unknown> = {}) => ({
  name: "gather-notes", description: "Gather notes.", tools: ["big", "boom"], maxSteps: 3,
  output: notesOutput, references: [], prompt: "Gather notes with the tools.", ...overrides,
});

const binding = (skill: string) => [{ index: 1, skill }, { index: 2, skill: "write" }];

function script(): LlmResponse[] {
  return [
    // planning: invalid plan plus a stray call, then no call at all, then a valid plan
    res([tc("submit_plan", { tasks: tasks(true) }), tc("big", { size: 1 })]),
    res([]),
    res([tc("submit_plan", { tasks: tasks(false) })]),
    // resolution: wrong format, then semantic problems, then a valid generated skill
    res([tc("submit_resolution", { bindings: "all", generated: [] })]),
    res([tc("submit_resolution", {
      bindings: [...binding("Bad Name"), { index: 9, skill: "ghost" }],
      generated: [generated({ name: "Bad Name", tools: ["nope", "big", "secret"], maxSteps: 99, references: ["missing"], output: { type: "string" } })],
    })]),
    res([tc("submit_resolution", { bindings: binding("gather-notes"), generated: [generated()] })]),
    // task 1: refusal, truncation, bad arguments, a failing tool, unreadable arguments; invalid submission; no tool call; forced submission
    res([
      tc("secret", {}), tc("big", { size: 30000 }), tc("big", { size: "many" }), tc("boom", {}),
      { ...tc("big", undefined), argsError: errorInfo("TOOL_ARGUMENTS_NOT_JSON", { detail: "Unexpected end of JSON input" }) },
    ]),
    res([tc("submit_result", { notes: 42 })]),
    res([]),
    res([tc("submit_result", { notes: "Three notes." })]),
    // task 2
    res([tc("read_knowledge", { names: ["style"] })]),
    res([tc("submit_result", { doc: "The document." })]),
  ];
}

describe("prompts sent to the model", () => {
  it("contain no Chinese text written by the framework when the skills and inputs are English", async () => {
    const llm = scriptedLlm(script());
    const runtime = new AgentRuntime({
      llm,
      tools: tools(),
      skillStore: new SkillStore(["/skills"], memorySkillFs({ ...skillFiles })),
      planCache: new PlanCache("/cache", memoryCacheFs()),
      bus: new EventBus({ capacity: 1000, now: () => new Date(0) }),
      flags: { maxConcurrency: 1, forceReplan: true, logResultMap: false, eventQueueCapacity: 1000 },
      log: () => undefined,
      generatedSkillPolicy: { isolate: [{ sink: "network", source: "personal-data" }] },
    });

    const result = await runtime.runPlan("flow", { topic: "An English topic." });
    expect(result).toMatchObject({ status: "succeeded", output: { doc: "The document." } });
    expect(llm.requests).toHaveLength(12);

    const sent = llm.requests.map((r) => JSON.stringify({ messages: r.messages, tools: r.tools }));
    const all = sent.join("\n");
    // Every path under test was actually taken.
    for (const marker of [
      "Make a plan", "cycle", "Call only submit_plan", "Did not call submit_plan",
      "wrong format", "invalid name", "maxSteps", "does not exist", "output schema", "together with", "tagged",
      "Run input", "Result of task 1 (gather)", "## style",
      "not among the tools", "[Truncated", "Invalid tool arguments", "Tool call failed", "are not valid JSON", "does not match the required format",
      "Call a tool to continue", "step limit",
    ]) {
      expect(all, marker).toContain(marker);
    }
    sent.forEach((text, i) => expect(CJK.test(text), `request ${i}: ${text.match(/.{0,40}[一-鿿].{0,40}/)?.[0]}`).toBe(false));
  });
});
