import { randomUUID } from "node:crypto";
import type { AgentFlags } from "./config";
import type { EventBus } from "./events";
import {
  dependencyInputsOf, findGeneratedToolProblems, findTaintedDependencyProblems, type GeneratedSkillPolicy,
} from "./generatedPolicy";
import type { LlmClient } from "./llm";
import { computeCacheKey, InvalidPlanNameError, type CachedPlan, type PlanCache } from "./planCache";
import { createPlan, PlanningError } from "./planner";
import { DEFAULT_TASK_TIMEOUT_MS, runTask, type TaskEnv } from "./react";
import { ResolutionError, resolveSkills } from "./resolver";
import { runSchedule, type ExecuteTask } from "./scheduler";
import { buildSystemPrompt, findSkillProblems, type PlanSkill, type SkillSet, type SkillStore } from "./skill";
import type { ToolRegistry } from "./tool";
import { findToolArgProblems } from "./toolArgs";
import type { ChatMessage, Plan, PlanTask, ResultMap, TaskResult, Usage } from "./types";

export const HISTORY_LIMIT = 20;
const DEFAULT_MAX_CONCURRENCY = 3;
const RESOLVER_TASK_INDEX = 0;
const RESOLVER_TITLE = "解析 skill";
const RESOLVER_SKILL = "resolver";
const SINGLE_TASK_INDEX = 1;
/** Planning and skill resolution are each bounded like a single task. */
const STAGE_TIMEOUT_MS = DEFAULT_TASK_TIMEOUT_MS;
const PLANNING_TIMEOUT_ERROR = "规划超时。";
const RESOLUTION_TIMEOUT_ERROR = "解析 skill 超时。";
/** How long `finish` waits for subscribers to drain before giving up on them. */
export const FLUSH_TIMEOUT_MS = 5000;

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
  /** Binds model-generated skills; write tools stay forbidden to them even without it. */
  generatedSkillPolicy?: GeneratedSkillPolicy;
};

type RunContext = { runId: string; startedAt: number };
type Outcome = { status: "succeeded"; output: unknown } | { status: "failed"; error: string };
type Bindings = Record<number, string>;
type Prepared =
  | { ok: true; plan: Plan; bindings: Bindings; skills: SkillSet; entry: TaskResult }
  | { ok: false; entry: TaskResult };

/** An error whose message is already the user-facing, prefixed reason. */
class StageError extends Error {}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Runs one stage; any failure becomes a StageError carrying `prefix` + the reason. */
async function stage<T>(prefix: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof StageError) throw err;
    // PlanningError and ResolutionError messages already start with their prefix.
    if (err instanceof PlanningError || err instanceof ResolutionError) throw new StageError(err.message);
    throw new StageError(`${prefix}${errorMessage(err)}`);
  }
}

/** Settles with `work`, or rejects with StageError(`message`) after `ms`. The timer is cleared either way. */
async function bounded<T>(work: () => Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StageError(message)), ms);
  });
  try {
    return await Promise.race([work(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function failed(error: string): Outcome {
  return { status: "failed", error };
}

/** Facade over the framework: plan-based runs and single-task runs. Neither entry point rejects. */
export class AgentRuntime {
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly newRunId: () => string;

  constructor(private readonly deps: RuntimeDeps) {
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((line) => console.log(line));
    this.newRunId = deps.newRunId ?? randomUUID;
  }

  async runPlan(planName: string, input: unknown): Promise<RunResult> {
    const run = this.begin({ plan: planName });
    const resultMap: ResultMap = new Map();
    try {
      const loaded = await this.loadSkills();
      if (!loaded.ok) return await this.finish(run, failed(loaded.error), resultMap);
      const planSkill = loaded.set.plans.get(planName);
      if (!planSkill) return await this.finish(run, failed(`plan skill「${planName}」不存在`), resultMap);

      const prepared = await this.preparePlan(run, planName, planSkill, loaded.set);
      resultMap.set(RESOLVER_TASK_INDEX, prepared.entry);
      if (!prepared.ok) return await this.finish(run, failed(prepared.entry.error ?? "规划失败"), resultMap);

      const executed = await this.executePlan(run, prepared, input);
      for (const [index, result] of executed) resultMap.set(index, result);
      return await this.finish(run, this.planOutcome(prepared, planSkill, resultMap), resultMap);
    } catch (err) {
      return this.finish(run, failed(`运行出错:${errorMessage(err)}`), resultMap);
    }
  }

  async runSingleTask(skillName: string, input: unknown, history?: ChatMessage[]): Promise<RunResult> {
    const run = this.begin({ skill: skillName });
    const resultMap: ResultMap = new Map();
    try {
      const loaded = await this.loadSkills();
      if (!loaded.ok) return await this.finish(run, failed(loaded.error), resultMap);
      const skill = loaded.set.steps.get(skillName);
      if (!skill) return await this.finish(run, failed(`skill「${skillName}」不存在`), resultMap);

      const result = await runTask(
        {
          runId: run.runId,
          taskIndex: SINGLE_TASK_INDEX,
          title: skill.name,
          skill,
          systemPrompt: buildSystemPrompt(skill, loaded.set),
          instruction: skill.description,
          input,
          deps: [],
          history: (history ?? []).slice(-HISTORY_LIMIT),
        },
        this.taskEnv(),
      );
      resultMap.set(SINGLE_TASK_INDEX, result);
      const outcome: Outcome =
        result.status === "succeeded"
          ? { status: "succeeded", output: result.output }
          : failed(result.error ?? "任务未成功。");
      return await this.finish(run, outcome, resultMap);
    } catch (err) {
      return this.finish(run, failed(`运行出错:${errorMessage(err)}`), resultMap);
    }
  }

  private begin(data: Record<string, unknown>): RunContext {
    let runId: string;
    try {
      runId = this.newRunId();
    } catch {
      runId = randomUUID();
    }
    let startedAt: number;
    try {
      startedAt = this.now();
    } catch {
      startedAt = Date.now();
    }
    const run = { runId, startedAt };
    this.deps.bus.publish({ type: "RUN_STARTED", runId, data });
    return run;
  }

  private async loadSkills(): Promise<{ ok: true; set: SkillSet } | { ok: false; error: string }> {
    let set: SkillSet;
    try {
      set = await this.deps.skillStore.load();
    } catch (err) {
      return { ok: false, error: `加载 skill 失败:${errorMessage(err)}` };
    }
    const tools = this.deps.tools.list();
    const problems = findSkillProblems(set, tools.map((t) => t.name));
    // Re-checked on every load: a file under generated/ may have been edited since it was resolved.
    for (const step of set.steps.values()) {
      if (step.generated) problems.push(...findGeneratedToolProblems(step, tools, this.deps.generatedSkillPolicy));
    }
    problems.push(...findToolArgProblems(set, tools));
    if (problems.length > 0) return { ok: false, error: `skill 配置有问题:${problems.join(";")}` };
    return { ok: true, set };
  }

  /** Cache lookup, or planning + resolution + saving generated skills + cache write. Never throws. */
  private async preparePlan(run: RunContext, planName: string, planSkill: PlanSkill, set: SkillSet): Promise<Prepared> {
    const { llm, tools, skillStore, flags } = this.deps;
    const startedAt = this.now();
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    const entry = (fields: Pick<TaskResult, "status" | "output" | "error">): TaskResult => ({
      ...fields,
      title: RESOLVER_TITLE,
      skill: RESOLVER_SKILL,
      durationMs: this.now() - startedAt,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      steps: 0,
    });
    const publish = (type: "PLAN_READY" | "SKILLS_RESOLVED", data: Record<string, unknown>) =>
      this.deps.bus.publish({ type, runId: run.runId, data });

    try {
      if (!flags.forceReplan) {
        const key = computeCacheKey(planName, set, tools.list());
        const cached = this.usableCachedPlan(await this.readCache(planName, key), set);
        if (cached) {
          publish("PLAN_READY", { plan: cached.plan, fromCache: true });
          publish("SKILLS_RESOLVED", { bindings: cached.bindings, generated: [] });
          const output = { bindings: cached.bindings, generated: [], fromCache: true };
          return { ok: true, plan: cached.plan, bindings: cached.bindings, skills: set, entry: entry({ status: "succeeded", output }) };
        }
      }

      const planned = await stage("规划失败:", () =>
        bounded(
          async () => {
            if (!set.planning) throw new PlanningError(["缺少 planning skill"]);
            return createPlan({ planningPrompt: set.planning.prompt, planPrompt: planSkill.prompt }, { llm });
          },
          STAGE_TIMEOUT_MS,
          PLANNING_TIMEOUT_ERROR,
        ),
      );
      usage.inputTokens += planned.usage.inputTokens;
      usage.outputTokens += planned.usage.outputTokens;
      const { plan } = planned;
      publish("PLAN_READY", { plan, fromCache: false });

      const resolved = await stage("解析 skill 失败:", () =>
        bounded(
          () =>
            resolveSkills(
              {
                plan, skills: set, tools: tools.list(), outputSkill: planSkill.outputSkill,
                policy: this.deps.generatedSkillPolicy,
              },
              { llm },
            ),
          STAGE_TIMEOUT_MS,
          RESOLUTION_TIMEOUT_ERROR,
        ),
      );
      usage.inputTokens += resolved.usage.inputTokens;
      usage.outputTokens += resolved.usage.outputTokens;
      const { bindings, generated } = resolved.resolution;

      const reloaded = await stage("解析 skill 失败:", async () => {
        for (const skill of generated) await skillStore.saveGenerated(skill);
        return skillStore.load();
      });
      // The key must come from the reloaded set: the next run's load includes the generated skills.
      const key = computeCacheKey(planName, reloaded, tools.list());
      await this.writeCache(planName, { key, plan, bindings });

      const generatedNames = generated.map((s) => s.name);
      publish("SKILLS_RESOLVED", { bindings, generated: generatedNames });
      const output = { bindings, generated: generatedNames, fromCache: false };
      return { ok: true, plan, bindings, skills: reloaded, entry: entry({ status: "succeeded", output }) };
    } catch (err) {
      const error = err instanceof StageError ? err.message : `规划失败:${errorMessage(err)}`;
      return { ok: false, entry: entry({ status: "failed", error }) };
    }
  }

  /** The cache key covers neither the policy nor the bindings, so a hit must pass the dependency rule again. */
  private usableCachedPlan(cached: CachedPlan | null, set: SkillSet): CachedPlan | null {
    if (!cached) return null;
    const problems = findTaintedDependencyProblems({
      plan: cached.plan, bindings: cached.bindings, ...dependencyInputsOf(set.steps.values()),
      tools: this.deps.tools.list(), policy: this.deps.generatedSkillPolicy,
    });
    if (problems.length === 0) return cached;
    this.warn(`warning: cached plan breaks the generated-skill policy, planning instead: ${problems.join("; ")}`);
    return null;
  }

  /** A cache read error is a miss; an unusable plan name stays an explicit failure. */
  private async readCache(planName: string, key: string): Promise<CachedPlan | null> {
    try {
      return await this.deps.planCache.get(planName, key);
    } catch (err) {
      if (err instanceof InvalidPlanNameError) throw new StageError(`读取 plan 缓存失败:${err.message}`);
      this.warn(`warning: plan cache read failed, planning instead: ${errorMessage(err)}`);
      return null;
    }
  }

  /** A cache write error is logged and the run goes on; an unusable plan name stays an explicit failure. */
  private async writeCache(planName: string, value: CachedPlan): Promise<void> {
    try {
      await this.deps.planCache.set(planName, value);
    } catch (err) {
      if (err instanceof InvalidPlanNameError) throw new StageError(`写入 plan 缓存失败:${err.message}`);
      this.warn(`warning: plan cache write failed, continuing without caching: ${errorMessage(err)}`);
    }
  }

  /** Runs tasks 1..n through the scheduler; results are keyed in index order and carry plan titles. */
  private async executePlan(
    run: RunContext,
    prepared: Extract<Prepared, { ok: true }>,
    input: unknown,
  ): Promise<ResultMap> {
    const { plan, bindings, skills } = prepared;
    const env = this.taskEnv();
    const execute: ExecuteTask = async (task, deps) => {
      const skill = skills.steps.get(bindings[task.index] ?? "");
      if (!skill) {
        const result = this.unboundResult(task, bindings[task.index]);
        this.publishTaskCompleted(run, task.index, result);
        return result;
      }
      return runTask(
        {
          runId: run.runId,
          taskIndex: task.index,
          title: task.title,
          skill,
          systemPrompt: buildSystemPrompt(skill, skills),
          instruction: task.instruction,
          input,
          deps,
        },
        env,
      );
    };
    const scheduled = await runSchedule(plan, execute, {
      maxConcurrency: this.maxConcurrency(),
      onSkipped: (task, result) => this.publishTaskCompleted(run, task.index, result),
    });

    const ordered: ResultMap = new Map();
    for (const task of [...plan.tasks].sort((a, b) => a.index - b.index)) {
      const result = scheduled.get(task.index);
      if (!result) continue;
      ordered.set(task.index, { ...result, title: task.title, skill: result.skill || (bindings[task.index] ?? "") });
    }
    return ordered;
  }

  private planOutcome(prepared: Extract<Prepared, { ok: true }>, planSkill: PlanSkill, resultMap: ResultMap): Outcome {
    const outputTask = prepared.plan.tasks.find((t) => prepared.bindings[t.index] === planSkill.outputSkill);
    if (!outputTask) return failed(`没有任务绑定到 outputSkill「${planSkill.outputSkill}」`);
    const result = resultMap.get(outputTask.index);
    if (result?.status === "succeeded") return { status: "succeeded", output: result.output };
    return failed(result?.error ?? `任务 ${outputTask.index} 没有结果`);
  }

  /** Publishes RUN_COMPLETED, flushes the bus and optionally logs the result map. Never throws. */
  private async finish(run: RunContext, outcome: Outcome, resultMap: ResultMap): Promise<RunResult> {
    const usage = { durationMs: this.safeElapsed(run), inputTokens: 0, outputTokens: 0 };
    for (const result of resultMap.values()) {
      usage.inputTokens += result.inputTokens;
      usage.outputTokens += result.outputTokens;
    }
    const output = outcome.status === "succeeded" ? outcome.output : undefined;
    const error = outcome.status === "failed" ? outcome.error : undefined;
    this.deps.bus.publish({ type: "RUN_COMPLETED", runId: run.runId, data: { status: outcome.status, usage, output, error } });
    await this.flushBus();
    if (this.deps.flags.logResultMap) this.logResultMap(run.runId, resultMap);
    return {
      runId: run.runId,
      status: outcome.status,
      ...(outcome.status === "succeeded" ? { output } : { error }),
      resultMap,
      usage,
    };
  }

  /** Waits for subscribers to drain, at most FLUSH_TIMEOUT_MS. Best-effort: never throws. */
  private async flushBus(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), FLUSH_TIMEOUT_MS);
    });
    try {
      const drained = this.deps.bus.flush().then(() => false as const);
      if (await Promise.race([drained, expired])) {
        this.warn(`warning: event subscribers did not finish within ${FLUSH_TIMEOUT_MS} ms; continuing`);
      }
    } catch {
      // flushing is best-effort; the run result stands
    } finally {
      clearTimeout(timer);
    }
  }

  private warn(line: string): void {
    try {
      this.log(line);
    } catch {
      // logging must not affect the run result
    }
  }

  private logResultMap(runId: string, resultMap: ResultMap): void {
    try {
      this.log(`RESULT MAP ${runId}`);
      this.log(JSON.stringify(Object.fromEntries(resultMap), null, 2));
    } catch {
      // logging must not affect the run result
    }
  }

  private safeElapsed(run: RunContext): number {
    try {
      return this.now() - run.startedAt;
    } catch {
      return 0;
    }
  }

  private taskEnv(): TaskEnv {
    const { llm, tools, bus } = this.deps;
    return { llm, tools, bus, now: this.now };
  }

  /** A finite integer >= 1: runSchedule never settles on NaN. */
  private maxConcurrency(): number {
    const value = this.deps.flags.maxConcurrency;
    return Number.isInteger(value) && value >= 1 ? value : DEFAULT_MAX_CONCURRENCY;
  }

  private publishTaskCompleted(run: RunContext, taskIndex: number, result: TaskResult): void {
    const { status, error, steps, durationMs, inputTokens, outputTokens } = result;
    this.deps.bus.publish({
      type: "TASK_COMPLETED",
      runId: run.runId,
      taskIndex,
      data: { status, error, steps, durationMs, inputTokens, outputTokens },
    });
  }

  private unboundResult(task: PlanTask, skillName: string | undefined): TaskResult {
    return {
      status: "failed",
      title: task.title,
      skill: skillName ?? "",
      error: `任务 ${task.index} 绑定的 skill「${skillName ?? ""}」不存在`,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      steps: 0,
    };
  }
}
