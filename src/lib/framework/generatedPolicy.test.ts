import { describe, it, expect } from "vitest";
import {
  findGeneratedToolProblems,
  findTaintedDependencyProblems,
  type GeneratedSkillPolicy,
  type ToolInfo,
} from "./generatedPolicy";

const tools: ToolInfo[] = [
  { name: "fetch", access: "read", tags: ["network"] },
  { name: "profile", access: "read", tags: ["personal-data"] },
  { name: "save", access: "write" },
];
const policy: GeneratedSkillPolicy = { isolate: [{ sink: "network", source: "personal-data" }] };
const task = (index: number, dependsOn: number[]) => ({ index, title: `t${index}`, instruction: "x", dependsOn });

describe("findGeneratedToolProblems", () => {
  it("rejects a generated skill that mixes sink and source tools", () => {
    expect(findGeneratedToolProblems({ name: "leaky", tools: ["fetch", "profile"] }, tools, policy)).toEqual([
      expect.stringMatching(/leaky.*network.*personal-data/),
    ]);
  });

  it("accepts a generated skill that stays on one side", () => {
    expect(findGeneratedToolProblems({ name: "research", tools: ["fetch"] }, tools, policy)).toEqual([]);
  });

  it("rejects a non-read tool even without a policy", () => {
    expect(findGeneratedToolProblems({ name: "writer", tools: ["save"] }, tools)).toEqual([
      'Generated skill "writer" may not use the non-read-only tool "save"',
    ]);
  });
});

describe("findTaintedDependencyProblems", () => {
  const chain = {
    plan: { tasks: [task(1, []), task(2, [1]), task(3, [2])] },
    bindings: { 1: "survey", 2: "analyze", 3: "research" },
    skillTools: { survey: ["profile"], analyze: [], research: ["fetch"] },
    tools, policy,
  };

  it("rejects a generated sink skill whose task depends indirectly on a source task", () => {
    const problems = findTaintedDependencyProblems({ ...chain, generatedNames: new Set(["research"]) });
    expect(problems).toEqual([expect.stringMatching(/Task 3.*research.*task 1/)]);
  });

  it("does not restrict hand-written skills", () => {
    expect(findTaintedDependencyProblems({ ...chain, generatedNames: new Set() })).toEqual([]);
  });
});
