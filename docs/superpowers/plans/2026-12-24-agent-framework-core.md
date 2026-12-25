# Agent 框架核心 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `src/lib/framework/` 下实现一个不含简历业务的 agent 框架:模型调用、工具、skill、钩子、事件总线、ReAct、规划、skill 解析、plan 缓存、入度调度,以及把它们串起来的运行时。

**Architecture:** 每个文件一个职责,所有外部依赖(模型、文件系统、时钟)通过参数注入,因此每个单元都能用 mock 单测。`AgentRuntime` 是唯一的对外门面,提供"按 plan 运行"和"单任务运行"两个入口。本计划只产出库和单元测试,不改任何页面和路由,不调用真实模型。

**Tech Stack:** TypeScript strict、zod 4(`z.toJSONSchema` / `z.fromJSONSchema`)、`openai`、`vitest`、Node 24。

**Spec:** `docs/design/backend/agent-framework.md`(执行者必须同时阅读)。本计划对应 `PLAN.md` 的阶段 2。阶段 3(简历生成迁移、设置页面、生成页改造)另写一份计划。

## Global Constraints

- 新增依赖只有 `openai`,开发依赖只有 `vitest`。不得引入其他依赖。
- `src/lib/framework/` 内不得出现任何简历业务知识,也不得 import `src/lib/agent/`、Prisma 或 Next.js。
- 框架内部一律用相对路径 import,不用 `@/` 别名。
- 所有 LLM 输出(工具参数、plan、绑定、生成的 skill、任务结果)用 zod 校验后才使用。
- 调度是确定性代码,不调用模型。
- 先写测试再写实现。每个单元 2 到 3 个基本用例,外加本计划 Review Focus 指定的用例。测试互相隔离,一个测试只验证一点。
- 单元测试里模型、文件系统、网络、时间全部 mock。本计划的任何步骤都不得发起真实的模型请求。
- 测试文件与被测文件同目录,命名 `<name>.test.ts`,显式 `import { describe, it, expect, vi } from "vitest"`。
- 给用户看的错误信息用中文;代码标识符和注释用英文。
- 提交信息用英文,在 `agent-framework` 分支上提交,不在 `main` 上提交。
- 每个任务结束前运行 `npm run check` 并修掉所有错误。
- 数值常量(取自设计文档):工具结果截断 20000 字符;plan 任务数 1 到 12;规划与解析各最多 3 次尝试;生成的 skill `maxSteps` 不超过 8;单任务超时 300000 毫秒;历史对话上限 20 条;并发默认 3;事件队列容量默认 1000。

## Review Focus

设计文档隐含、但基本用例不会碰到的五种情况。每条的测试已加到负责它的任务里。

1. 模型返回的工具参数不是合法 JSON:应作为错误观察返回给模型,任务继续(Task 7、Task 8)。
2. 模型接口中途抛错(断网、密钥无效):该任务记为失败并带上错误信息,下游被跳过,运行返回失败结果,不抛异常、不挂起(Task 8、Task 10、Task 14)。
3. 模型调用一直不返回:任务在超时后记为失败(Task 8)。
4. 某个事件订阅者抛错或处理很慢:不影响其他订阅者,也不拖慢或中断任务(Task 5)。
5. `skill.json` 格式错误,或 skill 引用了不存在的工具或 knowledge:在运行开始时就失败并指出是哪个 skill,而不是跑到一半才出错(Task 4、Task 14)。

## File Structure

```
vitest.config.mts                      vitest 配置
src/lib/framework/
  types.ts          跨文件共用的类型
  config.ts         从键值表解析模型配置和开关
  jsonSchema.ts     zod 与 JSON Schema 互转
  tool.ts           Tool 类型与 ToolRegistry
  skill.ts          skill 的类型、读取、合并、校验、system prompt 拼装
  events.ts         EventBus
  subscribers.ts    控制台和 JSONL 文件两个订阅者
  hooks.ts          工具钩子链与两个内置钩子
  llm.ts            LlmClient 接口与 OpenAI 实现
  react.ts          单个任务的 ReAct 循环
  plan.ts           plan 的 schema 与校验
  scheduler.ts      入度调度
  structuredCall.ts 强制工具提交、校验、回馈问题并重试的循环(规划与任务 0 共用,内部)
  planner.ts        规划
  resolver.ts       任务 0:解析 skill
  planCache.ts      plan 缓存
  run.ts            AgentRuntime 门面
  index.ts          对外导出
```

---

### Task 1: 测试工具与 check 脚本

**Files:**
- Create: `vitest.config.mts`, `src/lib/framework/smoke.test.ts`
- Modify: `package.json`(scripts、依赖)

**Interfaces:**
- Produces: `npm run test`、`npm run typecheck`、`npm run check`;命令 `npx vitest run <path>` 可用。

- [ ] **Step 1: 建分支**

Run: `git checkout -b agent-framework`

- [ ] **Step 2: 安装依赖**

Run: `npm install openai && npm install -D vitest`
Expected: `package.json` 的 `dependencies` 多出 `openai`,`devDependencies` 多出 `vitest`,没有其他新增。

- [ ] **Step 3: 写 `vitest.config.mts`**

`environment: "node"`;`include: ["src/**/*.test.ts"]`;`resolve.alias` 把 `@` 指到 `./src`(用 `node:path` 手写,不装插件)。

- [ ] **Step 4: 在 `package.json` 加脚本**

```json
"test": "vitest run",
"typecheck": "tsc --noEmit",
"check": "npm run typecheck && npm run lint && npm run test"
```

- [ ] **Step 5: 写冒烟测试 `src/lib/framework/smoke.test.ts`**

```ts
import { describe, it, expect } from "vitest";

describe("vitest setup", () => {
  it("runs", () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 6: 验证**

Run: `npm run check`
Expected: 类型检查、lint、测试全部通过,测试报告 1 passed。

- [ ] **Step 7: Commit**

```bash
git add package.json package-lock.json vitest.config.mts src/lib/framework/smoke.test.ts
git commit -m "chore: add vitest, openai and npm run check"
```

---

### Task 2: 共用类型与配置解析

**Files:**
- Create: `src/lib/framework/types.ts`, `src/lib/framework/config.ts`
- Test: `src/lib/framework/config.test.ts`
- Delete: `src/lib/framework/smoke.test.ts`

**Interfaces:**
- Produces(`types.ts`):

```ts
export type ModelTier = "fast" | "standard" | "strong";
export type JsonSchema = Record<string, unknown>;
export type Usage = { inputTokens: number; outputTokens: number };
export type TaskStatus = "succeeded" | "failed" | "skipped";
export type TaskResult = {
  status: TaskStatus; title: string; skill: string;
  output?: unknown; error?: string;
  durationMs: number; inputTokens: number; outputTokens: number; steps: number;
};
export type ResultMap = Map<number, TaskResult>;
export type PlanTask = { index: number; title: string; instruction: string; dependsOn: number[] };
export type Plan = { tasks: PlanTask[] };
export type DepResult = { index: number; title: string; output: unknown };
export type ChatMessage = { role: "user" | "assistant"; content: string };
export type LlmToolSpec = { name: string; description: string; parameters: JsonSchema };
```

- Produces(`config.ts`):

```ts
export type LlmConfig = { baseUrl?: string; apiKey: string; models: Record<ModelTier, string> };
export type LlmConfigResult = { ok: true; config: LlmConfig } | { ok: false; missing: string[] };
export function parseLlmConfig(source: Record<string, string | undefined>): LlmConfigResult;
export type AgentFlags = { maxConcurrency: number; forceReplan: boolean; logResultMap: boolean; eventQueueCapacity: number };
export function parseAgentFlags(source: Record<string, string | undefined>): AgentFlags;
```

- [ ] **Step 1: 写失败的测试 `config.test.ts`**

```ts
const full = { LLM_API_KEY: "k", LLM_MODEL_FAST: "f", LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" };

it("parses a complete config", () => {
  expect(parseLlmConfig({ ...full, LLM_BASE_URL: "http://x/v1" })).toEqual({
    ok: true,
    config: { baseUrl: "http://x/v1", apiKey: "k", models: { fast: "f", standard: "s", strong: "g" } },
  });
});

it("lists every missing variable", () => {
  expect(parseLlmConfig({ LLM_MODEL_STANDARD: "s", LLM_MODEL_STRONG: "g" })).toEqual({
    ok: false,
    missing: ["LLM_API_KEY", "LLM_MODEL_FAST"],
  });
});

it("applies flag defaults", () => {
  expect(parseAgentFlags({ NODE_ENV: "production" })).toEqual({
    maxConcurrency: 3, forceReplan: false, logResultMap: false, eventQueueCapacity: 1000,
  });
});

it("turns on result-map logging in development", () => {
  expect(parseAgentFlags({ NODE_ENV: "development" }).logResultMap).toBe(true);
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/config.test.ts`
Expected: FAIL,找不到 `./config`。

- [ ] **Step 3: 写 `types.ts` 和 `config.ts`**

空字符串视为缺失。`missing` 的顺序固定为 `LLM_API_KEY, LLM_MODEL_FAST, LLM_MODEL_STANDARD, LLM_MODEL_STRONG`。`LLM_BASE_URL` 可选。开关读取 `AGENT_MAX_CONCURRENCY`、`AGENT_FORCE_REPLAN`(值为 `"1"` 时为真)、`AGENT_LOG_RESULT_MAP`(显式 `"1"`/`"0"` 优先,否则看 `NODE_ENV === "development"`)、`AGENT_EVENT_QUEUE_CAPACITY`;非正整数回退到默认值。用 zod 解析。

- [ ] **Step 4: 运行,确认通过;删除冒烟测试**

Run: `git rm -q src/lib/framework/smoke.test.ts && npx vitest run src/lib/framework/config.test.ts`
Expected: 4 passed。

- [ ] **Step 5: Commit**

```bash
git add -A src/lib/framework
git commit -m "feat(framework): add shared types and config parsing"
```

---

### Task 3: 工具与 JSON Schema 转换

**Files:**
- Create: `src/lib/framework/jsonSchema.ts`, `src/lib/framework/tool.ts`
- Test: `src/lib/framework/tool.test.ts`

**Interfaces:**
- Consumes: `JsonSchema`, `LlmToolSpec`(Task 2)。
- Produces:

```ts
// jsonSchema.ts
export function toJsonSchema(schema: z.ZodType): JsonSchema;
export function validatorFromJsonSchema(schema: JsonSchema): z.ZodType; // throws InvalidSchemaError
export class InvalidSchemaError extends Error {}

// tool.ts
export type ToolAccess = "read" | "write";
export type ToolContext = { runId: string; taskIndex: number; input: unknown };
export interface Tool<I = unknown> {
  name: string; description: string; inputSchema: z.ZodType<I>; access: ToolAccess;
  execute(args: I, ctx: ToolContext): Promise<unknown>;
}
export function defineTool<I>(tool: Tool<I>): Tool<I>;
export class ToolRegistry {
  register(tool: Tool<any>): void;        // throws on duplicate name
  get(name: string): Tool | undefined;
  list(): Tool[];
  specs(names: string[]): LlmToolSpec[];  // unknown names are skipped
}
```

- [ ] **Step 1: 写失败的测试**

```ts
const echo = defineTool({
  name: "echo", description: "Echo text", access: "read",
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => text,
});

it("returns specs with JSON Schema parameters for the requested tools", () => {
  const registry = new ToolRegistry();
  registry.register(echo);
  const [spec] = registry.specs(["echo", "missing"]);
  expect(spec.name).toBe("echo");
  expect(spec.parameters).toMatchObject({ type: "object", required: ["text"] });
});

it("rejects a duplicate tool name", () => {
  const registry = new ToolRegistry();
  registry.register(echo);
  expect(() => registry.register(echo)).toThrow(/echo/);
});

it("builds a validator from a JSON Schema", () => {
  const validator = validatorFromJsonSchema({
    type: "object", properties: { n: { type: "number" } }, required: ["n"],
  });
  expect(validator.safeParse({ n: 1 }).success).toBe(true);
  expect(validator.safeParse({ n: "1" }).success).toBe(false);
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/tool.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`toJsonSchema` 用 `z.toJSONSchema`;`validatorFromJsonSchema` 用 `z.fromJSONSchema`,把它抛出的任何错误包成 `InvalidSchemaError`。

- [ ] **Step 4: 运行,确认通过**

Expected: 3 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add tool registry and JSON Schema helpers"
```

---

### Task 4: Skill 的读取、合并与校验

**Files:**
- Create: `src/lib/framework/skill.ts`
- Test: `src/lib/framework/skill.test.ts`

**Interfaces:**
- Consumes: `ModelTier`, `JsonSchema`(Task 2)。
- Produces:

```ts
export type StepSkill = {
  kind: "step"; name: string; description: string; tools: string[];
  modelTier: ModelTier; maxSteps: number; output: JsonSchema;
  references: string[]; generated: boolean; prompt: string;
};
export type PlanSkill = { kind: "plan"; name: string; outputSkill: string; prompt: string };
export type KnowledgeSkill = { kind: "knowledge"; name: string; description: string; prompt: string };
export type PlanningSkill = { kind: "planning"; name: string; prompt: string };
export type SkillSet = {
  planning: PlanningSkill | null;
  plans: Map<string, PlanSkill>; steps: Map<string, StepSkill>; knowledge: Map<string, KnowledgeSkill>;
};
export const stepSkillConfigSchema: z.ZodType; // skill.json of a step skill, without `prompt`
export interface SkillFs {
  readdir(dir: string): Promise<string[]>;   // [] when dir is missing
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  mkdir(dir: string): Promise<void>;         // recursive
}
export class SkillLoadError extends Error {}
export class SkillStore {
  constructor(roots: string[], fs: SkillFs); // later roots override earlier ones by name
  load(): Promise<SkillSet>;                 // throws SkillLoadError naming the file
  saveGenerated(skill: StepSkill): Promise<void>; // into <last root>/generated/<name>/
}
export const FRAMEWORK_PROMPT_SUFFIX: string;
export function buildSystemPrompt(step: StepSkill, set: SkillSet): string;
export function findSkillProblems(set: SkillSet, toolNames: string[]): string[];
```

目录约定:每个根目录下 `<name>/skill.json` + `<name>/SKILL.md`;另有 `generated/<name>/` 同样结构。`skill.json` 必有 `kind` 和 `name`。step 的缺省值:`tools: []`、`references: []`、`generated: false`、`modelTier: "standard"`、`maxSteps: 6`。

- [ ] **Step 1: 写失败的测试**

测试用一个内存版 `SkillFs`(测试文件内的 `memoryFs(files: Record<string, string>)` 辅助函数,`writeFile` 写回同一个对象)。

```ts
const stepJson = JSON.stringify({
  kind: "step", name: "analyze", description: "Analyze", tools: ["echo"], modelTier: "fast",
  maxSteps: 3, output: { type: "object" }, references: ["style"],
});
const knowledgeJson = JSON.stringify({ kind: "knowledge", name: "style", description: "Style guide" });

it("loads a step skill with its prompt", async () => {
  const fs = memoryFs({
    "/builtin/analyze/skill.json": stepJson, "/builtin/analyze/SKILL.md": "Do analysis.",
    "/builtin/style/skill.json": knowledgeJson, "/builtin/style/SKILL.md": "Be brief.",
  });
  const set = await new SkillStore(["/builtin"], fs).load();
  expect(set.steps.get("analyze")).toMatchObject({ modelTier: "fast", prompt: "Do analysis.", generated: false });
});

it("lets a later root override a skill by name", async () => {
  const fs = memoryFs({
    "/builtin/analyze/skill.json": stepJson, "/builtin/analyze/SKILL.md": "Built-in.",
    "/user/analyze/skill.json": stepJson, "/user/analyze/SKILL.md": "User version.",
  });
  const set = await new SkillStore(["/builtin", "/user"], fs).load();
  expect(set.steps.get("analyze")?.prompt).toBe("User version.");
});

it("builds a system prompt from the skill, its references and the framework suffix", async () => {
  /* load the first fixture, then: */
  const prompt = buildSystemPrompt(set.steps.get("analyze")!, set);
  expect(prompt).toContain("Do analysis.");
  expect(prompt).toContain("Be brief.");
  expect(prompt.endsWith(FRAMEWORK_PROMPT_SUFFIX)).toBe(true);
});

// Review Focus 5
it("fails to load a malformed skill.json and names the file", async () => {
  const fs = memoryFs({ "/builtin/bad/skill.json": "{ not json", "/builtin/bad/SKILL.md": "x" });
  await expect(new SkillStore(["/builtin"], fs).load()).rejects.toThrow(/\/builtin\/bad\/skill\.json/);
});

// Review Focus 5
it("reports a step skill that references an unknown tool or knowledge skill", async () => {
  /* load a set whose step has tools: ["nope"], references: ["ghost"] */
  expect(findSkillProblems(set, ["echo"])).toEqual([
    expect.stringContaining("nope"), expect.stringContaining("ghost"),
  ]);
});

it("saves a generated skill under the last root", async () => {
  const fs = memoryFs({});
  await new SkillStore(["/builtin", "/user"], fs).saveGenerated({ ...generatedSkill, name: "research" });
  expect(Object.keys(fs.files)).toEqual(
    expect.arrayContaining(["/user/generated/research/skill.json", "/user/generated/research/SKILL.md"]),
  );
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/skill.test.ts`

- [ ] **Step 3: 实现**

用 zod 的 discriminated union 按 `kind` 校验 `skill.json`。`saveGenerated` 写入时强制 `generated: true`,`prompt` 写进 `SKILL.md`,其余写进 `skill.json`。`findSkillProblems` 还要报告 plan skill 的 `outputSkill` 不存在于 steps 的情况。`FRAMEWORK_PROMPT_SUFFIX` 的内容(定稿文案):

```
完成后必须调用 submit_result 工具提交结果,参数必须符合它的格式。
每次调用工具前,先用一两句话说明你为什么这样做。
不要编造工具结果里没有的事实。
```

`buildSystemPrompt` 的拼接顺序:skill 正文、各引用的 knowledge(各以 `## <name>` 开头)、后缀;段间空一行。

- [ ] **Step 4: 运行,确认通过**

Expected: 6 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add skill store with layered roots and validation"
```

---

### Task 5: 事件总线与订阅者

**Files:**
- Create: `src/lib/framework/events.ts`, `src/lib/framework/subscribers.ts`
- Test: `src/lib/framework/events.test.ts`

**Interfaces:**
- Produces:

```ts
// events.ts
export type AgentEventType =
  | "RUN_STARTED" | "PLAN_READY" | "SKILLS_RESOLVED" | "TASK_STARTED" | "AGENT_THINKING"
  | "TOOL_INVOKED" | "TOOL_OBSERVATION" | "TASK_COMPLETED" | "RUN_COMPLETED";
export type AgentEventInput = { type: AgentEventType; runId: string; taskIndex?: number; data: Record<string, unknown> };
export type AgentEvent = AgentEventInput & { seq: number; ts: string };
export interface EventSubscriber { name: string; handle(event: AgentEvent): void | Promise<void> }
export function isDroppable(type: AgentEventType): boolean; // true only for AGENT_THINKING
export class EventBus {
  constructor(opts: { capacity: number; now?: () => Date; warn?: (message: string) => void });
  subscribe(subscriber: EventSubscriber): () => void; // returns unsubscribe
  publish(input: AgentEventInput): void;              // never throws, never awaits
  flush(): Promise<void>;                             // resolves when every queue is drained
  droppedCount(subscriberName: string): number;
}

// subscribers.ts
export function consoleSubscriber(log: (line: string) => void): EventSubscriber;
export function jsonlSubscriber(dir: string, appendFile: (path: string, line: string) => Promise<void>): EventSubscriber;
```

- [ ] **Step 1: 写失败的测试**

```ts
const input = (type: AgentEventType, runId = "r1"): AgentEventInput => ({ type, runId, data: {} });

it("delivers events in order with a per-run sequence", async () => {
  const bus = new EventBus({ capacity: 10 });
  const seen: AgentEvent[] = [];
  bus.subscribe({ name: "a", handle: (e) => { seen.push(e); } });
  bus.publish(input("RUN_STARTED"));
  bus.publish(input("RUN_STARTED", "r2"));
  bus.publish(input("RUN_COMPLETED"));
  await bus.flush();
  expect(seen.map((e) => [e.runId, e.seq])).toEqual([["r1", 1], ["r2", 1], ["r1", 2]]);
});

// Review Focus 4
it("isolates a throwing subscriber from the others", async () => {
  const warn = vi.fn();
  const bus = new EventBus({ capacity: 10, warn });
  const seen: string[] = [];
  bus.subscribe({ name: "bad", handle: () => { throw new Error("boom"); } });
  bus.subscribe({ name: "good", handle: (e) => { seen.push(e.type); } });
  bus.publish(input("RUN_STARTED"));
  await bus.flush();
  expect(seen).toEqual(["RUN_STARTED"]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("bad"));
});

// Review Focus 4
it("does not wait for a slow subscriber when publishing", () => {
  const bus = new EventBus({ capacity: 10 });
  bus.subscribe({ name: "slow", handle: () => new Promise(() => {}) });
  expect(() => bus.publish(input("RUN_STARTED"))).not.toThrow(); // returns synchronously
});

it("drops droppable events when a queue is full but keeps critical ones", async () => {
  const bus = new EventBus({ capacity: 1 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen: string[] = [];
  bus.subscribe({ name: "s", handle: async (e) => { await gate; seen.push(e.type); } });
  bus.publish(input("TASK_STARTED"));   // being handled
  bus.publish(input("TOOL_INVOKED"));   // fills the queue
  bus.publish(input("AGENT_THINKING")); // dropped
  bus.publish(input("TASK_COMPLETED")); // kept although full
  release();
  await bus.flush();
  expect(seen).toEqual(["TASK_STARTED", "TOOL_INVOKED", "TASK_COMPLETED"]);
  expect(bus.droppedCount("s")).toBe(1);
});

it("writes one JSON line per event to <dir>/<runId>.jsonl", async () => {
  const appendFile = vi.fn().mockResolvedValue(undefined);
  const subscriber = jsonlSubscriber("/logs", appendFile);
  await subscriber.handle({ ...input("RUN_STARTED"), seq: 1, ts: "t" });
  expect(appendFile).toHaveBeenCalledWith("/logs/r1.jsonl", expect.stringMatching(/"type":"RUN_STARTED".*\n$/));
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/events.test.ts`

- [ ] **Step 3: 实现**

每个订阅者一个数组队列加一个"是否正在消费"的标志;`publish` 入队后若未在消费就用 `queueMicrotask` 启动消费循环,循环里逐个 `await handle` 并 `try/catch`。"队列满"的判断是待处理条数 `>= capacity`(不含正在处理的那一条)。`consoleSubscriber` 的行格式:`[<runId> #<seq>] <type> task=<taskIndex 或 -> <data 的 JSON,截到 200 字符>`。

- [ ] **Step 4: 运行,确认通过**

Expected: 5 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add in-memory event bus with isolated subscribers"
```

---

### Task 6: 工具钩子

**Files:**
- Create: `src/lib/framework/hooks.ts`
- Test: `src/lib/framework/hooks.test.ts`

**Interfaces:**
- Consumes: `ToolContext`(Task 3)。
- Produces:

```ts
export const SUBMIT_RESULT = "submit_result";
export const MAX_TOOL_RESULT_CHARS = 20000;
export type ToolCall = { id: string; name: string; args: unknown };
export type HookDecision = { allow: true } | { allow: false; reason: string };
export interface ToolHook {
  name: string;
  before?(call: ToolCall, ctx: ToolContext): HookDecision;
  after?(call: ToolCall, result: unknown, ctx: ToolContext): unknown;
}
export class HookChain {
  constructor(hooks: ToolHook[]);
  before(call: ToolCall, ctx: ToolContext): HookDecision; // first denial wins
  after(call: ToolCall, result: unknown, ctx: ToolContext): unknown; // applied in order
}
export function whitelistHook(allowed: string[]): ToolHook; // SUBMIT_RESULT is always allowed
export function truncateHook(maxChars?: number): ToolHook;
```

- [ ] **Step 1: 写失败的测试**

```ts
const ctx = { runId: "r", taskIndex: 1, input: null };
const call = (name: string): ToolCall => ({ id: "c1", name, args: {} });

it("denies a tool that is not on the whitelist", () => {
  const chain = new HookChain([whitelistHook(["echo"])]);
  expect(chain.before(call("update_db"), ctx)).toEqual({ allow: false, reason: expect.stringContaining("update_db") });
});

it("always allows submit_result", () => {
  expect(new HookChain([whitelistHook([])]).before(call(SUBMIT_RESULT), ctx)).toEqual({ allow: true });
});

it("truncates an oversized result and says so", () => {
  const result = new HookChain([truncateHook(10)]).after(call("echo"), "x".repeat(50), ctx);
  expect(String(result).startsWith("x".repeat(10))).toBe(true);
  expect(String(result)).toContain("已截断");
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/hooks.test.ts`

- [ ] **Step 3: 实现**

`truncateHook`:结果是字符串就按原文量长度,否则按 `JSON.stringify` 后的长度;不超过上限时原样返回(不改变类型);超过时返回前 `maxChars` 个字符加 `\n[已截断,原文共 N 字符]`。拒绝原因的文案:`工具 <name> 不在本步骤的可用工具中。`

- [ ] **Step 4: 运行,确认通过**

Expected: 3 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add tool hook chain with whitelist and truncation"
```

---

### Task 7: 模型客户端

**Files:**
- Create: `src/lib/framework/llm.ts`
- Test: `src/lib/framework/llm.test.ts`

**Interfaces:**
- Consumes: `LlmConfig`(Task 2)、`ModelTier`、`LlmToolSpec`。
- Produces:

```ts
export type LlmToolCall = { id: string; name: string; args: unknown; argsError?: string };
export type LlmMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: LlmToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };
export type LlmRequest = { tier: ModelTier; messages: LlmMessage[]; tools: LlmToolSpec[]; forceTool?: string };
export type LlmResponse = { text: string; toolCalls: LlmToolCall[]; inputTokens: number; outputTokens: number };
export interface LlmClient { complete(request: LlmRequest): Promise<LlmResponse> }
export type ChatCompletionsApi = { chat: { completions: { create(body: Record<string, unknown>): Promise<unknown> } } };
export class OpenAiLlmClient implements LlmClient {
  constructor(config: LlmConfig, api?: ChatCompletionsApi); // default: new OpenAI({ apiKey, baseURL, maxRetries: 2 })
  complete(request: LlmRequest): Promise<LlmResponse>;
}
```

- [ ] **Step 1: 写失败的测试**

```ts
const config = { apiKey: "k", models: { fast: "m-fast", standard: "m-std", strong: "m-strong" } };
const reply = (message: Record<string, unknown>) => ({
  choices: [{ message }], usage: { prompt_tokens: 7, completion_tokens: 3 },
});
const fakeApi = (response: unknown) => {
  const create = vi.fn().mockResolvedValue(response);
  return { create, api: { chat: { completions: { create } } } };
};

it("sends the model for the requested tier and the tools as functions", async () => {
  const { create, api } = fakeApi(reply({ content: "hi" }));
  await new OpenAiLlmClient(config, api).complete({
    tier: "fast", messages: [{ role: "user", content: "q" }],
    tools: [{ name: "echo", description: "d", parameters: { type: "object" } }],
  });
  expect(create.mock.calls[0][0]).toMatchObject({
    model: "m-fast",
    tools: [{ type: "function", function: { name: "echo", description: "d", parameters: { type: "object" } } }],
  });
});

it("returns text, parsed tool calls and token usage", async () => {
  const { api } = fakeApi(reply({
    content: "thinking",
    tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: '{"text":"a"}' } }],
  }));
  const response = await new OpenAiLlmClient(config, api).complete({ tier: "fast", messages: [], tools: [] });
  expect(response).toEqual({
    text: "thinking", toolCalls: [{ id: "c1", name: "echo", args: { text: "a" } }],
    inputTokens: 7, outputTokens: 3,
  });
});

// Review Focus 1
it("flags tool-call arguments that are not valid JSON instead of throwing", async () => {
  const { api } = fakeApi(reply({
    content: null,
    tool_calls: [{ id: "c1", type: "function", function: { name: "echo", arguments: "{oops" } }],
  }));
  const response = await new OpenAiLlmClient(config, api).complete({ tier: "fast", messages: [], tools: [] });
  expect(response.toolCalls[0]).toMatchObject({ id: "c1", name: "echo", args: undefined, argsError: expect.any(String) });
});

it("forces a specific tool when asked", async () => {
  const { create, api } = fakeApi(reply({ content: "" }));
  await new OpenAiLlmClient(config, api).complete({ tier: "strong", messages: [], tools: [], forceTool: "submit_result" });
  expect(create.mock.calls[0][0]).toMatchObject({
    tool_choice: { type: "function", function: { name: "submit_result" } },
  });
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/llm.test.ts`

- [ ] **Step 3: 实现**

`tools` 为空数组时不发送 `tools` 字段。消息映射:assistant 的 `toolCalls` 转成 `tool_calls`(`arguments` 用 `JSON.stringify(args ?? {})`),tool 消息转成 `{ role: "tool", tool_call_id, content }`。接口返回用 zod 校验形状;`content` 为 `null` 时 `text` 为空串;`usage` 缺失时两个 token 数记 0。不设置温度等采样参数。

- [ ] **Step 4: 运行,确认通过**

Expected: 4 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add LLM client interface with OpenAI adapter"
```

---

### Task 8: ReAct 任务执行器

**Files:**
- Create: `src/lib/framework/react.ts`
- Test: `src/lib/framework/react.test.ts`

**Interfaces:**
- Consumes: `LlmClient`、`LlmMessage`、`LlmResponse`(Task 7);`ToolRegistry`(Task 3);`HookChain`、`whitelistHook`、`truncateHook`、`SUBMIT_RESULT`、`ToolHook`(Task 6);`EventBus`(Task 5);`StepSkill`(Task 4);`validatorFromJsonSchema`(Task 3)。
- Produces:

```ts
export const DEFAULT_TASK_TIMEOUT_MS = 300000;
export type TaskRequest = {
  runId: string; taskIndex: number; title: string;
  skill: StepSkill; systemPrompt: string; instruction: string;
  input: unknown; deps: DepResult[]; history?: ChatMessage[];
};
export type TaskEnv = {
  llm: LlmClient; tools: ToolRegistry; bus: EventBus;
  extraHooks?: ToolHook[]; now?: () => number; timeoutMs?: number;
};
export function runTask(request: TaskRequest, env: TaskEnv): Promise<TaskResult>; // never rejects
```

行为(设计文档 7.6):

1. 发布 `TASK_STARTED`(data: `title`、`skill`、`modelTier`)。
2. 消息列表:system = `systemPrompt`;然后是 `history` 各条;然后一条 user 消息,内容依次为 `instruction`、`运行输入:` + `input` 的 JSON、每个依赖一段 `任务 <index>(<title>)的结果:` + JSON。
3. 工具列表 = skill 白名单内已注册的工具 + `submit_result`(参数为 `skill.output`)。
4. 每步调用一次模型。返回的文字非空则发布 `AGENT_THINKING`。把 assistant 消息追加到列表。
5. 对每个工具调用按顺序处理:`argsError` 存在 → 观察为错误;钩子拒绝 → 观察为拒绝原因;是 `submit_result` → 用 `skill.output` 的校验器校验,通过则任务成功并立即结束,不通过则观察为校验错误;其他工具 → 用其 `inputSchema` 校验参数,执行,结果过 `after` 钩子。工具抛错时观察为错误信息。除成功提交外,每次都发布 `TOOL_INVOKED` 和 `TOOL_OBSERVATION`(data: `tool`、`isError`、`result`),并追加一条 tool 消息。
6. 模型没有任何工具调用 → 追加 user 消息 `请调用工具继续,或调用 submit_result 提交结果。`
7. 用完 `skill.maxSteps` 步仍未成功 → 追加 user 消息 `步数已用尽,请立即调用 submit_result 提交你目前最好的结果。`,只提供 `submit_result` 并设 `forceTool`,再调用一次模型。这次提交通过即成功,否则失败,错误为 `步数用尽且未提交合格的结果。`
8. 模型调用抛错 → 失败,错误为 `模型调用失败:<message>`。超过 `timeoutMs` → 失败,错误为 `任务超时。`
9. 结束时发布 `TASK_COMPLETED`(data: `status`、`error`、`steps`、`durationMs`、`inputTokens`、`outputTokens`)。`steps` 是模型调用次数,token 数是各次调用之和。

- [ ] **Step 1: 写失败的测试**

测试文件内的辅助:`scriptedLlm(responses: LlmResponse[])` 返回一个按顺序吐出预设回复并记录请求的 `LlmClient`;`toolCall(name, args, id = "c1")` 和 `res({ text?, toolCalls? })` 构造回复;`makeEnv(llm)` 注册一个 `echo` 工具并返回 `{ env, events }`,其中 `events` 收集总线上的事件类型;`makeRequest(overrides)` 构造 `maxSteps: 3`、`tools: ["echo"]`、`output` 为 `{ answer: string }` 的请求。

```ts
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
  expect(await runTask(makeRequest(), env)).toMatchObject({ status: "failed", error: expect.stringContaining("步数用尽") });
});

// Review Focus 1
it("returns malformed tool arguments to the model as an error observation", async () => {
  const llm = scriptedLlm([
    res({ toolCalls: [{ id: "c1", name: "echo", args: undefined, argsError: "Unexpected token" }] }),
    res({ toolCalls: [toolCall("submit_result", { answer: "ok" })] }),
  ]);
  const { env } = makeEnv(llm);
  expect((await runTask(makeRequest(), env)).status).toBe("succeeded");
  expect(llm.requests[1].messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("Unexpected token") });
});

// Review Focus 2
it("fails the task without rejecting when the model call throws", async () => {
  const llm = { complete: vi.fn().mockRejectedValue(new Error("401 invalid key")) };
  const { env } = makeEnv(llm);
  expect(await runTask(makeRequest(), env)).toMatchObject({ status: "failed", error: expect.stringContaining("401 invalid key") });
});

// Review Focus 3
it("fails the task when the model call never returns", async () => {
  const llm = { complete: () => new Promise<never>(() => {}) };
  const { env } = makeEnv(llm, { timeoutMs: 20 });
  expect(await runTask(makeRequest(), env)).toMatchObject({ status: "failed", error: "任务超时。" });
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/react.test.ts`

- [ ] **Step 3: 实现 `runTask`**

把"处理一次工具调用"抽成独立函数,返回 `{ observation, isError, submitted?: unknown }`。超时用 `Promise.race` 包住整个循环。钩子链 = `[whitelistHook(skill.tools), ...extraHooks, truncateHook()]`。tool 消息的内容:字符串原样,其余 `JSON.stringify`。

- [ ] **Step 4: 运行,确认通过**

Expected: 7 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add ReAct task runner"
```

---

### Task 9: Plan 的 schema 与校验

**Files:**
- Create: `src/lib/framework/plan.ts`
- Test: `src/lib/framework/plan.test.ts`

**Interfaces:**
- Consumes: `Plan`、`PlanTask`(Task 2)。
- Produces:

```ts
export const MAX_PLAN_TASKS = 12;
export const planSchema: z.ZodType<Plan>;
export function validatePlan(plan: Plan): string[]; // empty when valid; messages in Chinese
```

- [ ] **Step 1: 写失败的测试**

```ts
const task = (index: number, dependsOn: number[] = []): PlanTask => ({ index, title: `t${index}`, instruction: "do", dependsOn });

it("accepts a valid diamond-shaped plan", () => {
  expect(validatePlan({ tasks: [task(1), task(2), task(3, [1, 2]), task(4, [3])] })).toEqual([]);
});

it("rejects a dependency cycle", () => {
  expect(validatePlan({ tasks: [task(1, [2]), task(2, [1])] })).toEqual([expect.stringContaining("环")]);
});

it("rejects a dependency on a task that does not exist", () => {
  expect(validatePlan({ tasks: [task(1, [5])] })).toEqual([expect.stringContaining("5")]);
});

it("rejects indices that are not 1..n", () => {
  expect(validatePlan({ tasks: [task(1), task(3)] })).not.toEqual([]);
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/plan.test.ts`

- [ ] **Step 3: 实现**

依次检查:任务数在 1 到 `MAX_PLAN_TASKS`;序号恰为 1 到 n 且不重复;`dependsOn` 不含自身、不重复、都存在;无环。环检测用 Kahn 算法:反复移除入度为 0 的任务,最后还有剩余即有环,错误信息列出剩余的序号。前面的检查不通过时不再做环检测。

- [ ] **Step 4: 运行,确认通过**

Expected: 4 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add plan schema and validation"
```

---

### Task 10: 入度调度器

**Files:**
- Create: `src/lib/framework/scheduler.ts`
- Test: `src/lib/framework/scheduler.test.ts`

**Interfaces:**
- Consumes: `Plan`、`PlanTask`、`TaskResult`、`ResultMap`、`DepResult`(Task 2)。调用方保证 plan 已通过 `validatePlan`。
- Produces:

```ts
export type ExecuteTask = (task: PlanTask, deps: DepResult[]) => Promise<TaskResult>;
export type ScheduleOptions = {
  maxConcurrency: number;
  onSkipped?: (task: PlanTask, result: TaskResult) => void;
};
export function runSchedule(plan: Plan, execute: ExecuteTask, options: ScheduleOptions): Promise<ResultMap>;
```

- [ ] **Step 1: 写失败的测试**

辅助:`ok(output)` 返回一个成功的 `TaskResult`;`task(index, dependsOn)` 同 Task 9;`deferred()` 返回 `{ promise, resolve }`。

```ts
it("passes each task the outputs of its declared dependencies only", async () => {
  const seen = new Map<number, DepResult[]>();
  const execute: ExecuteTask = async (t, deps) => { seen.set(t.index, deps); return ok(`out${t.index}`); };
  await runSchedule({ tasks: [task(1), task(2), task(3, [1])] }, execute, { maxConcurrency: 3 });
  expect(seen.get(3)).toEqual([{ index: 1, title: "t1", output: "out1" }]);
});

it("starts independent tasks concurrently up to the limit", async () => {
  const gates = [deferred(), deferred(), deferred()];
  const started: number[] = [];
  const execute: ExecuteTask = (t) => { started.push(t.index); return gates[t.index - 1].promise; };
  const done = runSchedule({ tasks: [task(1), task(2), task(3)] }, execute, { maxConcurrency: 2 });
  await Promise.resolve();
  expect(started).toEqual([1, 2]);
  gates[0].resolve(ok(1));
  await vi.waitFor(() => expect(started).toEqual([1, 2, 3]));
  gates[1].resolve(ok(2)); gates[2].resolve(ok(3));
  await done;
});

it("skips every descendant of a failed task and still runs unrelated tasks", async () => {
  const execute: ExecuteTask = async (t) =>
    t.index === 1 ? { ...ok(null), status: "failed", output: undefined, error: "boom" } : ok(t.index);
  const skipped: number[] = [];
  const results = await runSchedule(
    { tasks: [task(1), task(2, [1]), task(3, [2]), task(4)] }, execute,
    { maxConcurrency: 3, onSkipped: (t) => skipped.push(t.index) },
  );
  expect([1, 2, 3, 4].map((i) => results.get(i)?.status)).toEqual(["failed", "skipped", "skipped", "succeeded"]);
  expect(results.get(3)?.error).toContain("1");
  expect(skipped).toEqual([2, 3]);
});

// Review Focus 2
it("records a failure and finishes when execute rejects", async () => {
  const execute: ExecuteTask = async () => { throw new Error("crash"); };
  const results = await runSchedule({ tasks: [task(1), task(2, [1])] }, execute, { maxConcurrency: 1 });
  expect(results.get(1)).toMatchObject({ status: "failed", error: expect.stringContaining("crash") });
  expect(results.get(2)?.status).toBe("skipped");
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/scheduler.test.ts`

- [ ] **Step 3: 实现**

设计文档 7.4 的算法:入度表、就绪队列(按序号升序取)、在跑计数。一个任务结束时写入结果表(每个键只写一次),成功则把依赖者入度减 1 并把降到 0 的入队;失败则沿依赖关系把所有后代标记为 `skipped`(错误为 `因任务 <失败的序号> 失败而跳过。`,用量各项为 0,`skill` 为空串),并对每个调用 `onSkipped`。就绪队列空且无在跑任务时 resolve。被跳过的任务在结果表里的 `title` 取自 plan。

- [ ] **Step 4: 运行,确认通过**

Expected: 4 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add deterministic in-degree scheduler"
```

---

### Task 11: 规划

**Files:**
- Create: `src/lib/framework/planner.ts`
- Test: `src/lib/framework/planner.test.ts`

**Interfaces:**
- Consumes: `LlmClient`(Task 7)、`planSchema`、`validatePlan`(Task 9)、`toJsonSchema`(Task 3)。
- Produces:

```ts
export const SUBMIT_PLAN = "submit_plan";
export const DEFAULT_MAX_ATTEMPTS = 3;
export class PlanningError extends Error { constructor(public readonly problems: string[]) }
export function createPlan(
  input: { planningPrompt: string; planPrompt: string },
  env: { llm: LlmClient; maxAttempts?: number },
): Promise<{ plan: Plan; usage: Usage }>; // throws PlanningError
```

- [ ] **Step 1: 写失败的测试**

复用 Task 8 的 `scriptedLlm` 思路(在本测试文件内各自定义,不跨文件共享)。`planCall(tasks)` 返回一个调用 `submit_plan` 的回复。

```ts
const valid = [{ index: 1, title: "read", instruction: "read it", dependsOn: [] }];
const cyclic = [
  { index: 1, title: "a", instruction: "a", dependsOn: [2] },
  { index: 2, title: "b", instruction: "b", dependsOn: [1] },
];

it("returns the plan the model submits", async () => {
  const llm = scriptedLlm([planCall(valid)]);
  const { plan } = await createPlan({ planningPrompt: "HOW", planPrompt: "WHAT" }, { llm });
  expect(plan.tasks).toEqual(valid);
  expect(llm.requests[0]).toMatchObject({ tier: "strong", forceTool: "submit_plan" });
});

it("feeds validation problems back and retries", async () => {
  const llm = scriptedLlm([planCall(cyclic), planCall(valid)]);
  const { plan } = await createPlan({ planningPrompt: "HOW", planPrompt: "WHAT" }, { llm });
  expect(plan.tasks).toEqual(valid);
  expect(JSON.stringify(llm.requests[1].messages)).toContain("环");
});

it("gives up after the maximum number of attempts", async () => {
  const llm = scriptedLlm([planCall(cyclic), planCall(cyclic), planCall(cyclic)]);
  await expect(createPlan({ planningPrompt: "HOW", planPrompt: "WHAT" }, { llm })).rejects.toBeInstanceOf(PlanningError);
  expect(llm.requests).toHaveLength(3);
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/planner.test.ts`

- [ ] **Step 3: 实现**

system 消息 = `planningPrompt`;user 消息 = `请为下面的流程制定 plan:\n\n` + `planPrompt`。唯一的工具是 `submit_plan`(参数为 `planSchema` 的 JSON Schema),并设 `forceTool`。模型没调用该工具、参数不符合 `planSchema`、或 `validatePlan` 有问题,都算一次失败的尝试:把 assistant 消息和一条列出问题的 tool 消息(没有工具调用时用 user 消息)追加后重试。`usage` 是各次尝试之和。模型调用抛出的错误不捕获,直接向上抛。

- [ ] **Step 4: 运行,确认通过**

Expected: 3 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add LLM planner with validation retries"
```

---

### Task 12: 任务 0,解析 skill

**Files:**
- Create: `src/lib/framework/resolver.ts`
- Test: `src/lib/framework/resolver.test.ts`

**Interfaces:**
- Consumes: `LlmClient`(Task 7)、`SkillSet`、`StepSkill`、`stepSkillConfigSchema`(Task 4)、`Tool`(Task 3)、`validatorFromJsonSchema`(Task 3)、`DEFAULT_MAX_ATTEMPTS`(Task 11)。
- Produces:

```ts
export const SUBMIT_RESOLUTION = "submit_resolution";
export const GENERATED_MAX_STEPS = 8;
export type Resolution = { bindings: Record<number, string>; generated: StepSkill[] };
export type ResolveInput = { plan: Plan; skills: SkillSet; tools: Tool[]; outputSkill: string };
export class ResolutionError extends Error { constructor(public readonly problems: string[]) }
export function validateResolution(resolution: Resolution, input: ResolveInput): string[];
export function resolveSkills(
  input: ResolveInput, env: { llm: LlmClient; maxAttempts?: number },
): Promise<{ resolution: Resolution; usage: Usage }>; // throws ResolutionError
```

- [ ] **Step 1: 写失败的测试**

辅助:`skillSet(steps: StepSkill[])`、`step(name, overrides)`、`readTool(name)` / `writeTool(name)`、`plan(n)` 生成 n 个互不依赖的任务。

```ts
const input: ResolveInput = {
  plan: plan(2), skills: skillSet([step("read-jd"), step("write")]),
  tools: [readTool("fetch_url"), writeTool("update_db")], outputSkill: "write",
};

it("accepts bindings to existing skills with exactly one output task", () => {
  expect(validateResolution({ bindings: { 1: "read-jd", 2: "write" }, generated: [] }, input)).toEqual([]);
});

it("rejects a generated skill that asks for a write tool", () => {
  const generated = [step("research", { tools: ["update_db"], generated: true })];
  expect(validateResolution({ bindings: { 1: "research", 2: "write" }, generated }, input))
    .toEqual([expect.stringContaining("update_db")]);
});

it("rejects a resolution in which no task produces the final output", () => {
  expect(validateResolution({ bindings: { 1: "read-jd", 2: "read-jd" }, generated: [] }, input))
    .toEqual([expect.stringContaining("write")]);
});

it("retries with the problems when the model's resolution is invalid", async () => {
  const llm = scriptedLlm([
    resolutionCall({ bindings: { 1: "read-jd" }, generated: [] }),            // task 2 unbound
    resolutionCall({ bindings: { 1: "read-jd", 2: "write" }, generated: [] }),
  ]);
  const { resolution } = await resolveSkills(input, { llm });
  expect(resolution.bindings).toEqual({ 1: "read-jd", 2: "write" });
  expect(llm.requests).toHaveLength(2);
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/resolver.test.ts`

- [ ] **Step 3: 实现**

`validateResolution` 依次检查并收集全部问题:每个任务都有绑定;绑定的名字存在于已有 steps 或 `generated`;恰好一个任务绑定到 `outputSkill`;每个生成的 skill:名字不与任何已有 skill(四种都算)重复、`tools` 都已注册且权限为 `read`、`maxSteps` 不超过 `GENERATED_MAX_STEPS`、`references` 都存在于 knowledge、`output` 能被 `validatorFromJsonSchema` 接受、没有被任何任务绑定的生成 skill 视为问题。

`resolveSkills`:中档模型(`standard`)。system 消息说明规则(优先绑定已有 skill;没有合适的才生成;生成的 skill 只能用只读工具;最终产出必须由 `<outputSkill>` 完成)。user 消息给出 plan 的 JSON、已有 step skill 的名字和简介、工具的名字、说明和权限、knowledge 的名字和简介。唯一的工具 `submit_resolution`,参数为 `{ bindings: [{ index, skill }], generated: [<step 配置 + prompt>] }`,设 `forceTool`。把数组形式的 bindings 转成 `Record<number, string>`;生成的 skill 强制 `generated: true`,缺省 `modelTier: "standard"`。重试方式同 Task 11。

- [ ] **Step 4: 运行,确认通过**

Expected: 4 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add skill resolver with guarded skill generation"
```

---

### Task 13: Plan 缓存

**Files:**
- Create: `src/lib/framework/planCache.ts`
- Test: `src/lib/framework/planCache.test.ts`

**Interfaces:**
- Consumes: `SkillSet`(Task 4)、`Tool`(Task 3)、`Plan`、`planSchema`(Task 9)。
- Produces:

```ts
export type CachedPlan = { key: string; plan: Plan; bindings: Record<number, string> };
export function computeCacheKey(planName: string, skills: SkillSet, tools: Tool[]): string; // sha256 hex
export interface CacheFs {
  readFile(path: string): Promise<string | null>; // null when missing
  writeFile(path: string, content: string): Promise<void>; // creates parent dirs
}
export class PlanCache {
  constructor(dir: string, fs: CacheFs);
  get(planName: string, key: string): Promise<CachedPlan | null>;
  set(planName: string, value: CachedPlan): Promise<void>;
}
```

- [ ] **Step 1: 写失败的测试**

```ts
it("produces the same key for the same skills and tools", () => {
  expect(computeCacheKey("resume", set, tools)).toBe(computeCacheKey("resume", cloneOf(set), tools));
});

it("changes the key when the plan skill text changes", () => {
  const edited = withPlanPrompt(set, "resume", "A different flow");
  expect(computeCacheKey("resume", edited, tools)).not.toBe(computeCacheKey("resume", set, tools));
});

it("returns null when the stored key does not match", async () => {
  const fs = memoryCacheFs();
  const cache = new PlanCache("/cache", fs);
  await cache.set("resume", { key: "old", plan: { tasks: [task(1)] }, bindings: { 1: "write" } });
  expect(await cache.get("resume", "new")).toBeNull();
  expect(await cache.get("resume", "old")).toMatchObject({ bindings: { 1: "write" } });
});

it("treats a corrupt cache file as a miss", async () => {
  const fs = memoryCacheFs({ "/cache/resume.json": "{broken" });
  expect(await new PlanCache("/cache", fs).get("resume", "k")).toBeNull();
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/planCache.test.ts`

- [ ] **Step 3: 实现**

键的输入(设计文档 7.3):planning skill 的正文;名为 `planName` 的 plan skill 的全部字段;全部 step skill 的全部字段;全部 knowledge 的名字和简介;全部工具的名字和权限。各集合按名字排序后 `JSON.stringify`,用 `node:crypto` 的 sha256。文件路径 `<dir>/<planName>.json`。读取时用 zod 校验形状,任何不合法都返回 `null`。

- [ ] **Step 4: 运行,确认通过**

Expected: 4 passed。

- [ ] **Step 5: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add content-hashed plan cache"
```

---

### Task 14: 运行时门面

**Files:**
- Create: `src/lib/framework/run.ts`, `src/lib/framework/index.ts`
- Test: `src/lib/framework/run.test.ts`

**Interfaces:**
- Consumes: 前面所有任务的导出。
- Produces:

```ts
export const HISTORY_LIMIT = 20;
export type RunResult = {
  runId: string; status: "succeeded" | "failed";
  output?: unknown; error?: string;
  resultMap: ResultMap;
  usage: { durationMs: number; inputTokens: number; outputTokens: number };
};
export type RuntimeDeps = {
  llm: LlmClient; tools: ToolRegistry; skillStore: SkillStore; planCache: PlanCache;
  bus: EventBus; flags: AgentFlags;
  newRunId?: () => string; now?: () => number; log?: (line: string) => void;
};
export class AgentRuntime {
  constructor(deps: RuntimeDeps);
  runPlan(planName: string, input: unknown): Promise<RunResult>;           // never rejects
  runSingleTask(skillName: string, input: unknown, history?: ChatMessage[]): Promise<RunResult>; // never rejects
}
```

`index.ts` 重新导出各文件的公开符号。

`runPlan` 的流程(设计文档第 7 节):

1. 生成 `runId`;`skillStore.load()`;`findSkillProblems` 有问题、或 plan skill 不存在 → 直接返回失败(不发起任何模型调用)。
2. 发布 `RUN_STARTED`。
3. 计算缓存键。`flags.forceReplan` 为假且缓存命中 → 用缓存的 plan 和绑定,结果表第 0 项为成功,`output: { bindings, generated: [], fromCache: true }`。
4. 否则 `createPlan` → `resolveSkills` → 对每个生成的 skill 调 `saveGenerated` → 重新 `load()` → 用重新加载后的集合计算键并 `planCache.set`。结果表第 0 项的 `output: { bindings, generated: <名字列表>, fromCache: false }`,token 数为规划与解析之和。必须在保存生成的 skill 之后再算键,否则下次加载时集合里多了生成的 skill,键对不上,缓存永远不命中。
5. 第 0 项的 `title` 为 `解析 skill`,`skill` 为 `resolver`。发布 `PLAN_READY`(`plan`、`fromCache`)和 `SKILLS_RESOLVED`(`bindings`、`generated`)。
6. `runSchedule`,`maxConcurrency` 取自 `flags`。`execute` 对每个任务用绑定的 skill 调 `runTask`,`systemPrompt` 用 `buildSystemPrompt`。`onSkipped` 里发布该任务的 `TASK_COMPLETED`。
7. 最终产出 = 绑定到 plan skill 的 `outputSkill` 的那个任务的结果。它成功则运行成功,否则运行失败,`error` 取该任务的错误。
8. 规划或解析抛错(`PlanningError`、`ResolutionError`、模型调用错误)→ 运行失败,`error` 为 `规划失败:` 或 `解析 skill 失败:` 加具体问题;第 0 项记为失败。
9. 发布 `RUN_COMPLETED`(`status`、`usage`、`output`、`error`);`await bus.flush()`。
10. `flags.logResultMap` 为真时,调用 `log` 输出一行 `RESULT MAP <runId>`,随后是把结果表转成普通对象后的 `JSON.stringify(obj, null, 2)`。
11. `usage` 是结果表各项之和,`durationMs` 是整次运行的墙上时间。

`runSingleTask`:加载 skill 并做同样的问题检查;skill 不存在则失败;`history` 只保留最后 `HISTORY_LIMIT` 条;发布 `RUN_STARTED`;调 `runTask`(`taskIndex: 1`,`title` 取 skill 的 `name`,`instruction` 取 skill 的 `description`,`deps: []`);结果表只有键 1;其余同第 9 到 11 步。不经过规划、解析、缓存和调度。

- [ ] **Step 1: 写失败的测试**

辅助:`makeRuntime({ llm, flags?, cache? })` 用内存版 `SkillFs`(Task 4 的测试辅助思路,在本文件内定义)装入一个 planning skill、一个 plan skill `flow`(`outputSkill: "write"`)、两个 step skill `read` 和 `write`,注册一个 `echo` 工具,返回 `{ runtime, events, logs, cacheFs, skillFs }`。`scriptedLlm` 按顺序给出规划、解析、各任务的回复。

```ts
it("plans, resolves, runs the tasks and returns the output task's result", async () => {
  const { runtime, events } = makeRuntime({
    llm: scriptedLlm([
      planCall([{ index: 1, title: "read", instruction: "r", dependsOn: [] },
                { index: 2, title: "write", instruction: "w", dependsOn: [1] }]),
      resolutionCall({ bindings: { 1: "read", 2: "write" }, generated: [] }),
      submit({ text: "jd" }),
      submit({ doc: "final" }),
    ]),
  });
  const result = await runtime.runPlan("flow", { jd: "x" });
  expect(result).toMatchObject({ status: "succeeded", output: { doc: "final" } });
  expect([...result.resultMap.keys()]).toEqual([0, 1, 2]);
  expect(events[0]).toBe("RUN_STARTED");
  expect(events.at(-1)).toBe("RUN_COMPLETED");
});

it("skips planning and resolution when the plan cache hits", async () => {
  const first = makeRuntime({ llm: scriptedLlm([/* plan, resolution, two submits as above */]) });
  await first.runtime.runPlan("flow", {});
  const llm = scriptedLlm([submit({ text: "jd" }), submit({ doc: "again" })]);
  const second = makeRuntime({ llm, cacheFs: first.cacheFs });
  const result = await second.runtime.runPlan("flow", {});
  expect(llm.requests).toHaveLength(2);
  expect(result.resultMap.get(0)?.output).toMatchObject({ fromCache: true });
});

it("runs a single task with only the most recent history", async () => {
  const llm = scriptedLlm([submit({ doc: "edited" })]);
  const { runtime } = makeRuntime({ llm });
  const history = Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, content: `m${i}` }));
  const result = await runtime.runSingleTask("write", { message: "shorter" }, history);
  expect(result).toMatchObject({ status: "succeeded", output: { doc: "edited" } });
  const sent = JSON.stringify(llm.requests[0].messages);
  expect(sent).toContain("m29");
  expect(sent).not.toContain("m9\"");
});

it("logs the whole result map when the flag is on", async () => {
  const { runtime, logs } = makeRuntime({ llm: scriptedLlm([submit({ doc: "d" })]), flags: { logResultMap: true } });
  await runtime.runSingleTask("write", {});
  expect(logs.join("\n")).toContain("RESULT MAP");
});

// Review Focus 2
it("returns a failed run instead of rejecting when planning cannot reach the model", async () => {
  const { runtime } = makeRuntime({ llm: { complete: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) } });
  const result = await runtime.runPlan("flow", {});
  expect(result).toMatchObject({ status: "failed", error: expect.stringContaining("ECONNREFUSED") });
});

// Review Focus 5
it("fails before calling the model when a skill references an unknown tool", async () => {
  const llm = { complete: vi.fn() };
  const { runtime } = makeRuntime({ llm, stepOverrides: { read: { tools: ["no_such_tool"] } } });
  const result = await runtime.runPlan("flow", {});
  expect(result).toMatchObject({ status: "failed", error: expect.stringContaining("no_such_tool") });
  expect(llm.complete).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: 运行,确认失败**

Run: `npx vitest run src/lib/framework/run.test.ts`

- [ ] **Step 3: 实现 `AgentRuntime` 和 `index.ts`**

`runPlan` 拆成私有方法:`preparePlan`(第 3 到 5 步,返回 plan、绑定和第 0 项结果)、`executePlan`(第 6 步)、`finish`(第 9 到 11 步,两个入口共用)。两个公开方法的最外层各有一个 `try/catch`,把任何未预期的错误转成失败的 `RunResult`。

- [ ] **Step 4: 运行,确认通过**

Expected: 6 passed。

- [ ] **Step 5: 全量检查**

Run: `npm run check`
Expected: 类型检查、lint、全部测试通过。

- [ ] **Step 6: Commit**

```bash
git add src/lib/framework
git commit -m "feat(framework): add AgentRuntime facade for plan and single-task runs"
```

---

### Task 15: 文档同步

**Files:**
- Modify: `docs/design/backend/agent-framework.md`(第 12 节文件布局;Decisions)
- Modify: `PLAN.md`(阶段 2 标记完成)

**Interfaces:** 无。

- [ ] **Step 1: 更新设计文档第 12 节**

把文件布局改成本计划 File Structure 一节的实际文件清单。

- [ ] **Step 2: 记录偏差**

实现过程中凡与设计文档不一致的地方,在 Decisions 里各加一行(做了什么 + 为什么)。没有偏差则不加。

- [ ] **Step 3: 更新 `PLAN.md`**

在阶段表的阶段 2 一行的"产出"末尾加 `(已完成)`。

- [ ] **Step 4: 验证**

Run: `npm run check`
Expected: 全部通过。

- [ ] **Step 5: Commit**

```bash
git add docs PLAN.md
git commit -m "docs: sync agent framework design with implementation"
```
