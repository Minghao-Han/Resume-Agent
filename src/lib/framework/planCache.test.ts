import { describe, it, expect } from "vitest";
import { z } from "zod";
import { computeCacheKey, InvalidPlanNameError, PlanCache, type CacheFs } from "./planCache";
import type { SkillSet, StepSkill } from "./skill";
import type { Tool } from "./tool";

function step(name: string, over: Partial<StepSkill> = {}): StepSkill {
  return {
    kind: "step", name, description: `${name} desc`, tools: ["read_a"], modelTier: "standard",
    maxSteps: 6, output: { type: "object", properties: { a: {}, b: {} } }, references: [],
    generated: false, prompt: `${name} prompt`, ...over,
  };
}

function makeSet(): SkillSet {
  return {
    planning: { kind: "planning", name: "planning", prompt: "How to plan" },
    plans: new Map([["resume", { kind: "plan", name: "resume", outputSkill: "write", prompt: "Flow" }]]),
    steps: new Map([["read", step("read")], ["write", step("write")]]),
    knowledge: new Map([["style", { kind: "knowledge", name: "style", description: "Style guide", readPrompt: async () => "body" }]]),
  };
}

function tool(name: string, access: "read" | "write"): Tool {
  return { name, description: `${name} d`, inputSchema: z.object({}), access, execute: async () => null };
}

const tools = [tool("read_a", "read"), tool("write_b", "write")];

function cloneOf(s: SkillSet): SkillSet {
  // Reverse insertion order and key order to prove the key is stable.
  return {
    planning: s.planning && { ...s.planning },
    plans: new Map([...s.plans].reverse().map(([k, v]) => [k, { ...v }])),
    steps: new Map([...s.steps].reverse().map(([k, v]) => [k, { ...v, output: { ...v.output } }])),
    knowledge: new Map([...s.knowledge].reverse().map(([k, v]) => [k, { ...v }])),
  };
}

function withPlanPrompt(s: SkillSet, name: string, prompt: string): SkillSet {
  const c = cloneOf(s);
  c.plans.set(name, { ...c.plans.get(name)!, prompt });
  return c;
}

/** A copy of `s` whose first step skill has `key` set to `value`. */
function withStepField(s: SkillSet, key: keyof StepSkill, value: unknown): SkillSet {
  const c = cloneOf(s);
  const [name, first] = [...s.steps][0];
  c.steps.set(name, { ...first, [key]: value });
  return c;
}

function memoryCacheFs(initial: Record<string, string> = {}): CacheFs & { files: Record<string, string> } {
  const files = { ...initial };
  return {
    files,
    readFile: async (p) => (p in files ? files[p] : null),
    writeFile: async (p, c) => { files[p] = c; },
  };
}

const task = (index: number) => ({ index, title: `t${index}`, instruction: "do", dependsOn: [] });

describe("computeCacheKey", () => {
  const set = makeSet();
  it("produces the same key for the same skills and tools", () => {
    expect(computeCacheKey("resume", set, tools)).toBe(computeCacheKey("resume", cloneOf(set), tools));
  });
  it("is independent of tool order", () => {
    expect(computeCacheKey("resume", set, tools)).toBe(computeCacheKey("resume", set, [...tools].reverse()));
  });
  it("is a sha256 hex string", () => {
    expect(computeCacheKey("resume", set, tools)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("changes when the plan skill text changes", () => {
    const edited = withPlanPrompt(set, "resume", "A different flow");
    expect(computeCacheKey("resume", edited, tools)).not.toBe(computeCacheKey("resume", set, tools));
  });
  it("changes when the planning skill text changes", () => {
    const c = cloneOf(set);
    c.planning = { kind: "planning", name: "planning", prompt: "other" };
    expect(computeCacheKey("resume", c, tools)).not.toBe(computeCacheKey("resume", set, tools));
  });
  it("changes when a step skill field changes", () => {
    const c = cloneOf(set);
    c.steps.set("read", step("read", { maxSteps: 3 }));
    expect(computeCacheKey("resume", c, tools)).not.toBe(computeCacheKey("resume", set, tools));
  });
  it("changes when a knowledge description changes but not its body", () => {
    const c = cloneOf(set);
    c.knowledge.set("style", { kind: "knowledge", name: "style", description: "Changed", readPrompt: async () => "body" });
    expect(computeCacheKey("resume", c, tools)).not.toBe(computeCacheKey("resume", set, tools));
    const d = cloneOf(set);
    d.knowledge.set("style", { kind: "knowledge", name: "style", description: "Style guide", readPrompt: async () => "new body" });
    expect(computeCacheKey("resume", d, tools)).toBe(computeCacheKey("resume", set, tools));
  });
  it("changes when a tool access changes", () => {
    expect(computeCacheKey("resume", set, [tool("read_a", "write"), tools[1]]))
      .not.toBe(computeCacheKey("resume", set, tools));
  });
  it("changes the key when a tool's tags change", () => {
    const tagged = tools.map((t) => (t.name === "read_a" ? { ...t, tags: ["network"] } : t));
    expect(computeCacheKey("resume", set, tagged)).not.toBe(computeCacheKey("resume", set, tools));
  });
  it("changes the key when a step skill's pinned tool arguments change", () => {
    const a = withStepField(set, "toolArgs", { read_a: { mode: "x" } });
    const b = withStepField(set, "toolArgs", { read_a: { mode: "y" } });
    expect(computeCacheKey("resume", a, tools)).not.toBe(computeCacheKey("resume", b, tools));
  });
  it("separates plans made for different planning inputs", () => {
    const zh = computeCacheKey("resume", set, tools, { language: "Chinese" });
    const en = computeCacheKey("resume", set, tools, { language: "English" });
    expect(zh).not.toBe(en);
    expect(computeCacheKey("resume", cloneOf(set), tools, { language: "English" })).toBe(en);
    expect(computeCacheKey("resume", set, tools)).not.toBe(en);
  });
  it("works without a planning skill or plan skill", () => {
    const c = cloneOf(set);
    c.planning = null;
    expect(computeCacheKey("missing", c, tools)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("PlanCache", () => {
  it("returns null when the stored key does not match", async () => {
    const cache = new PlanCache("/cache", memoryCacheFs());
    await cache.set("resume", { key: "old", plan: { tasks: [task(1)] }, bindings: { 1: "write" } });
    expect(await cache.get("resume", "new")).toBeNull();
    expect(await cache.get("resume", "old")).toMatchObject({ bindings: { 1: "write" } });
  });
  it("returns null when nothing is stored", async () => {
    expect(await new PlanCache("/cache", memoryCacheFs()).get("resume", "k")).toBeNull();
  });
  it("treats a corrupt cache file as a miss", async () => {
    const fs = memoryCacheFs({ "/cache/resume.json": "{broken" });
    expect(await new PlanCache("/cache", fs).get("resume", "k")).toBeNull();
  });
  it("treats a well-formed JSON of the wrong shape as a miss", async () => {
    const fs = memoryCacheFs({ "/cache/resume.json": JSON.stringify({ key: "k", plan: {}, bindings: {} }) });
    expect(await new PlanCache("/cache", fs).get("resume", "k")).toBeNull();
  });
  it("treats non-integer binding keys as a miss", async () => {
    const fs = memoryCacheFs({
      "/cache/resume.json": JSON.stringify({ key: "k", plan: { tasks: [task(1)] }, bindings: { x: "write" } }),
    });
    expect(await new PlanCache("/cache", fs).get("resume", "k")).toBeNull();
  });
  it("writes to <dir>/<planName>.json", async () => {
    const fs = memoryCacheFs();
    await new PlanCache("/cache", fs).set("resume", { key: "k", plan: { tasks: [task(1)] }, bindings: { 1: "w" } });
    expect(Object.keys(fs.files)).toEqual(["/cache/resume.json"]);
  });
  it("rejects plan names that could escape the cache directory", async () => {
    const fs = memoryCacheFs();
    const cache = new PlanCache("/cache", fs);
    const value = { key: "k", plan: { tasks: [task(1)] }, bindings: {} };
    await expect(cache.set("../evil", value)).rejects.toMatchObject({ info: { code: "PLAN_NAME_INVALID", params: { plan: "../evil" } } });
    await expect(cache.get("a/b", "k")).rejects.toBeInstanceOf(InvalidPlanNameError);
    expect(fs.files).toEqual({});
  });
});
