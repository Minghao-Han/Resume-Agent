import { describe, it, expect } from "vitest";
import { z } from "zod";
import { toJsonSchema } from "./jsonSchema";
import type { SkillSet, StepSkill } from "./skill";
import { defineTool } from "./tool";
import { applyPinnedArgs, findToolArgProblems, hidePinnedParams } from "./toolArgs";
import type { LlmToolSpec } from "./types";

function step(name: string, overrides: Partial<StepSkill> = {}): StepSkill {
  return {
    kind: "step", name, description: `${name} desc`, tools: [], modelTier: "standard", maxSteps: 6,
    output: { type: "object" }, references: [], generated: false, prompt: `${name} prompt`, ...overrides,
  };
}

function skillSet(steps: StepSkill[]): SkillSet {
  return { planning: null, plans: new Map(), steps: new Map(steps.map((s) => [s.name, s])), knowledge: new Map() };
}

const search = defineTool({
  name: "search", description: "Search", access: "read",
  inputSchema: z.object({ query: z.string(), columns: z.array(z.enum(["a", "b", "c"])).min(1) }),
  execute: async (args) => args,
});
const spec: LlmToolSpec = { name: "search", description: "Search", parameters: toJsonSchema(search.inputSchema) };
const setWith = (overrides: Partial<StepSkill>) => skillSet([step("lookup", { tools: ["search"], ...overrides })]);

describe("hidePinnedParams", () => {
  it("hides pinned parameters from the tool spec", () => {
    const hidden = hidePinnedParams(spec, { columns: ["a"] });
    expect(Object.keys(hidden.parameters.properties as object)).toEqual(["query"]);
    expect(hidden.parameters.required).toEqual(["query"]);
  });

  it("leaves a spec without pinned parameters as it is", () => {
    expect(hidePinnedParams(spec, undefined)).toEqual(spec);
  });
});

describe("applyPinnedArgs", () => {
  it("merges pinned values over what the model sent", () => {
    expect(applyPinnedArgs({ query: "x", columns: ["c"] }, { columns: ["a"] })).toEqual({ query: "x", columns: ["a"] });
  });
});

describe("findToolArgProblems", () => {
  it("accepts pinned arguments that fit the tool's schema", () => {
    expect(findToolArgProblems(setWith({ toolArgs: { search: { columns: ["a", "b"] } } }), [search])).toEqual([]);
  });

  it("reports pinned arguments for a tool the skill does not list", () => {
    const set = setWith({ tools: [], toolArgs: { search: { columns: ["a"] } } });
    expect(findToolArgProblems(set, [search])).toEqual([
      { code: "SKILL_PINS_ARGS_OF_UNLISTED_TOOL", params: { skill: "lookup", tool: "search" } },
    ]);
  });

  it("reports a pinned key the tool does not have", () => {
    expect(findToolArgProblems(setWith({ toolArgs: { search: { limit: 5 } } }), [search])).toEqual([
      { code: "SKILL_PINS_UNKNOWN_ARG", params: { skill: "lookup", tool: "search", arg: "limit" } },
    ]);
  });

  it("reports a pinned value of the wrong type", () => {
    expect(findToolArgProblems(setWith({ toolArgs: { search: { columns: ["z"] } } }), [search])).toEqual([
      { code: "SKILL_PINS_INVALID_ARG", params: { skill: "lookup", tool: "search", arg: "columns" } },
    ]);
  });

  it("reports a pinned value that breaks a refinement of the tool's schema", () => {
    const refined = defineTool({
      name: "search", description: "Search", access: "read",
      inputSchema: z.object({ query: z.string(), tags: z.array(z.string()).refine((a) => a.length <= 2, "too many") }),
      execute: async (args) => args,
    });
    expect(findToolArgProblems(setWith({ toolArgs: { search: { tags: ["a", "b", "c"] } } }), [refined])).toEqual([
      { code: "SKILL_PINS_INVALID_ARG", params: { skill: "lookup", tool: "search", arg: "tags" } },
    ]);
  });

  it("accepts a valid pinned value whose property schema is a reference", () => {
    const referenced = defineTool({
      name: "search", description: "Search", access: "read",
      inputSchema: z.object({ query: z.string(), mode: z.enum(["x", "y"]).meta({ id: "PinMode" }) }),
      execute: async (args) => args,
    });
    expect(findToolArgProblems(setWith({ toolArgs: { search: { mode: "x" } } }), [referenced])).toEqual([]);
  });

  it("does not report a required argument the skill leaves to the model", () => {
    expect(findToolArgProblems(setWith({ toolArgs: { search: { columns: ["c"] } } }), [search])).toEqual([]);
  });

  it("reports pinned arguments on a generated skill", () => {
    const set = setWith({ generated: true, toolArgs: { search: { columns: ["a"] } } });
    expect(findToolArgProblems(set, [search])).toEqual([{ code: "GENERATED_SKILL_PINS_ARGS", params: { skill: "lookup" } }]);
  });
});
