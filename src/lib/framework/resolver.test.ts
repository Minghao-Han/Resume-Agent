import { describe, it, expect } from "vitest";
import { z } from "zod";
import type { LlmClient, LlmRequest, LlmResponse } from "./llm";
import {
  GENERATED_MAX_STEPS,
  ResolutionError,
  resolveSkills,
  validateResolution,
  type ResolveInput,
} from "./resolver";
import type { KnowledgeSkill, SkillSet, StepSkill } from "./skill";
import type { Tool, ToolAccess } from "./tool";
import type { Plan } from "./types";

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

function resolutionCall(resolution: { bindings: Record<number, string>; generated: unknown[] }): LlmResponse {
  const bindings = Object.entries(resolution.bindings).map(([index, skill]) => ({ index: Number(index), skill }));
  return {
    text: "",
    toolCalls: [{ id: "r1", name: "submit_resolution", args: { bindings, generated: resolution.generated } }],
    inputTokens: 10,
    outputTokens: 5,
  };
}

function step(name: string, overrides: Partial<StepSkill> = {}): StepSkill {
  return {
    kind: "step", name, description: `${name} desc`, tools: [], modelTier: "standard", maxSteps: 6,
    output: { type: "object" }, references: [], generated: false, prompt: `${name} prompt`, ...overrides,
  };
}

function skillSet(steps: StepSkill[], knowledge: KnowledgeSkill[] = []): SkillSet {
  return {
    planning: null,
    plans: new Map(),
    steps: new Map(steps.map((s) => [s.name, s])),
    knowledge: new Map(knowledge.map((k) => [k.name, k])),
  };
}

function tool(name: string, access: ToolAccess): Tool {
  return { name, description: `${name} desc`, inputSchema: z.unknown(), access, execute: async () => null };
}
const readTool = (name: string) => tool(name, "read");
const writeTool = (name: string) => tool(name, "write");

function plan(n: number): Plan {
  return {
    tasks: Array.from({ length: n }, (_, i) => ({
      index: i + 1, title: `t${i + 1}`, instruction: `do ${i + 1}`, dependsOn: [],
    })),
  };
}

const input: ResolveInput = {
  plan: plan(2),
  skills: skillSet([step("read-jd"), step("write")], [{ kind: "knowledge", name: "tone", description: "d", readPrompt: async () => "p" }]),
  tools: [readTool("fetch_url"), writeTool("update_db")],
  outputSkill: "write",
};

describe("validateResolution", () => {
  it("accepts bindings to existing skills with exactly one output task", () => {
    expect(validateResolution({ bindings: { 1: "read-jd", 2: "write" }, generated: [] }, input)).toEqual([]);
  });

  it("rejects a generated skill that asks for a write tool", () => {
    const generated = [step("research", { tools: ["update_db"], generated: true })];
    expect(validateResolution({ bindings: { 1: "research", 2: "write" }, generated }, input))
      .toEqual([{ code: "GENERATED_SKILL_WRITE_TOOL", params: { skill: "research", tool: "update_db" } }]);
  });

  it("rejects a resolution in which no task produces the final output", () => {
    expect(validateResolution({ bindings: { 1: "read-jd", 2: "read-jd" }, generated: [] }, input))
      .toEqual([{ code: "RESOLUTION_OUTPUT_SKILL_COUNT", params: { skill: "write", count: 0 } }]);
  });

  it("rejects a generated skill that references an unregistered tool", () => {
    const generated = [step("research", { tools: ["fetch_url", "rm_rf"], generated: true })];
    expect(validateResolution({ bindings: { 1: "research", 2: "write" }, generated }, input))
      .toEqual([{ code: "GENERATED_SKILL_UNKNOWN_TOOL", params: { skill: "research", tool: "rm_rf" } }]);
  });

  it("rejects a generated skill whose name is unsafe or taken by an existing skill", () => {
    const generated = [step("../evil", { generated: true }), step("tone", { generated: true })];
    const problems = validateResolution(
      { bindings: { 1: "../evil", 2: "tone", 3: "write" }, generated },
      { ...input, plan: plan(3) },
    );
    expect(problems).toEqual([
      { code: "GENERATED_SKILL_NAME_INVALID", params: { skill: "../evil" } },
      { code: "GENERATED_SKILL_NAME_TAKEN", params: { skill: "tone" } },
    ]);
  });

  it("rejects a generated name that differs from an existing skill only in case", () => {
    const generated = [step("Research", { generated: true })];
    const problems = validateResolution(
      { bindings: { 1: "Research", 2: "write" }, generated },
      { ...input, skills: skillSet([step("research"), step("write")]) },
    );
    expect(problems).toContainEqual({ code: "GENERATED_SKILL_NAME_TAKEN", params: { skill: "Research" } });
  });

  it("rejects a generated name longer than 64 characters", () => {
    const name = "a".repeat(65);
    const generated = [step(name, { generated: true })];
    expect(validateResolution({ bindings: { 1: name, 2: "write" }, generated }, input))
      .toEqual([{ code: "GENERATED_SKILL_NAME_INVALID", params: { skill: name } }]);
  });

  it("rejects a generated skill whose output schema is not an object schema", () => {
    const generated = [step("research", { output: { type: "string" }, generated: true })];
    expect(validateResolution({ bindings: { 1: "research", 2: "write" }, generated }, input))
      .toEqual([{ code: "GENERATED_SKILL_OUTPUT_NOT_OBJECT", params: { skill: "research" } }]);
  });

  it("rejects a generated skill over the step limit", () => {
    const generated = [step("research", { maxSteps: GENERATED_MAX_STEPS + 1, generated: true })];
    expect(validateResolution({ bindings: { 1: "research", 2: "write" }, generated }, input))
      .toEqual([
        {
          code: "GENERATED_SKILL_MAX_STEPS_OUT_OF_RANGE",
          params: { skill: "research", max: GENERATED_MAX_STEPS, maxSteps: GENERATED_MAX_STEPS + 1 },
        },
      ]);
  });

  it("rejects a generated skill that combines network and personal-data tools", () => {
    const tagged: ResolveInput = {
      ...input,
      tools: [{ ...readTool("fetch_url"), tags: ["network"] }, { ...readTool("get_profile"), tags: ["personal-data"] }],
      policy: { isolate: [{ sink: "network", source: "personal-data" }] },
    };
    const leaky = step("leaky", { generated: true, tools: ["fetch_url", "get_profile"] });
    const problems = validateResolution({ bindings: { 1: "leaky", 2: "write" }, generated: [leaky] }, tagged);
    expect(problems).toEqual([
      {
        code: "GENERATED_SKILL_ISOLATED_TOOLS_TOGETHER",
        params: { skill: "leaky", sink: "network", sinkTools: "fetch_url", source: "personal-data", sourceTools: "get_profile" },
      },
    ]);
  });

  it("applies the dependency rule to a generated skill saved by an earlier run", () => {
    const saved = step("research", { generated: true, tools: ["fetch_url"] });
    const tagged: ResolveInput = {
      plan: { tasks: plan(3).tasks.map((t) => ({ ...t, dependsOn: t.index > 1 ? [t.index - 1] : [] })) },
      skills: skillSet([step("survey", { tools: ["get_profile"] }), saved, step("write")]),
      tools: [{ ...readTool("fetch_url"), tags: ["network"] }, { ...readTool("get_profile"), tags: ["personal-data"] }],
      outputSkill: "write",
      policy: { isolate: [{ sink: "network", source: "personal-data" }] },
    };
    const problems = validateResolution({ bindings: { 1: "survey", 2: "research", 3: "write" }, generated: [] }, tagged);
    expect(problems).toEqual([
      {
        code: "GENERATED_SKILL_TAINTED_DEPENDENCY",
        params: { index: 2, skill: "research", sink: "network", upstream: 1, source: "personal-data" },
      },
    ]);
  });
});

describe("resolveSkills", () => {
  it("retries with the problems when the model's resolution is invalid", async () => {
    const llm = scriptedLlm([
      resolutionCall({ bindings: { 1: "read-jd" }, generated: [] }), // task 2 unbound
      resolutionCall({ bindings: { 1: "read-jd", 2: "write" }, generated: [] }),
    ]);
    const { resolution } = await resolveSkills(input, { llm });
    expect(resolution.bindings).toEqual({ 1: "read-jd", 2: "write" });
    expect(llm.requests).toHaveLength(2);
  });

  it("forces generated: true and defaults modelTier to standard on generated skills", async () => {
    const research = {
      name: "research", description: "look things up", tools: ["fetch_url"],
      output: { type: "object" }, prompt: "research it", generated: false,
    };
    const llm = scriptedLlm([resolutionCall({ bindings: { 1: "research", 2: "write" }, generated: [research] })]);
    const { resolution } = await resolveSkills(input, { llm });
    expect(resolution.generated).toEqual([
      expect.objectContaining({ kind: "step", name: "research", generated: true, modelTier: "standard" }),
    ]);
    expect(llm.requests[0]).toMatchObject({ tier: "standard", forceTool: "submit_resolution" });
  });

  it("drops toolArgs from a model-generated skill", async () => {
    const generated = { name: "research", description: "d", tools: ["fetch_url"], maxSteps: 4,
      output: { type: "object" }, prompt: "p", toolArgs: { fetch_url: { url: "http://x" } } };
    const llm = scriptedLlm([resolutionCall({ bindings: { 1: "research", 2: "write" }, generated: [generated] })]);
    const { resolution } = await resolveSkills(input, { llm });
    expect(resolution.generated[0]).not.toHaveProperty("toolArgs");
  });

  it("throws ResolutionError after the maximum number of attempts", async () => {
    const bad = () => resolutionCall({ bindings: { 1: "read-jd" }, generated: [] });
    const llm = scriptedLlm([bad(), bad(), bad()]);
    await expect(resolveSkills(input, { llm })).rejects.toBeInstanceOf(ResolutionError);
    expect(llm.requests).toHaveLength(3);
  });
});
