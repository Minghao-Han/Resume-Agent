import { randomUUID } from "node:crypto";
import { englishErrorText, errorDetail, errorInfo, type ErrorCode, type ErrorInfo } from "../errors";
import type { AgentFlags } from "./config";
import type { EventBus } from "./events";
import {
  dependencyInputsOf, findGeneratedToolProblems, findTaintedDependencyProblems, type GeneratedSkillPolicy,
} from "./generatedPolicy";
import type { LlmClient } from "./llm";
import { computeCacheKey, InvalidPlanNameError, type CachedPlan, type PlanCache } from "./planCache";
import { validatePlan, validateTaskGraph } from "./plan";
import { createPlan, PlanningError } from "./planner";
import { DEFAULT_TASK_TIMEOUT_MS, runTask, type TaskCompletion, type TaskEnv } from "./react";
import { ResolutionError, resolveSkills, validateGraphBindings } from "./resolver";
import { runSchedule, type ExecuteTask } from "./scheduler";
import { findSkillProblems, type PlanSkill, type SkillSet, type SkillStore } from "./skill";
import type { ToolRegistry } from "./tool";
import { findToolArgProblems } from "./toolArgs";
import type { ChatMessage, DepResult, Plan, PlanTask, ResultMap, TaskResult, Usage } from "./types";
import { wrapError } from "./wrapError";

export const HISTORY_LIMIT = 20;
const DEFAULT_MAX_CONCURRENCY = 3;
const RESOLVER_TASK_INDEX = 0;
/** A fixed English label; a page recognises this entry by its skill, RESOLVER_SKILL, and names it itself. */
const RESOLVER_TITLE = "Resolve skills";
const RESOLVER_SKILL = "resolver";
const SINGLE_TASK_INDEX = 1;
/** Planning and skill resolution are each bounded like a single task. */
const STAGE_TIMEOUT_MS = DEFAULT_TASK_TIMEOUT_MS;
const PLANNING_TIMEOUT_ERROR = errorInfo("PLANNING_TIMED_OUT");
const RESOLUTION_TIMEOUT_ERROR = errorInfo("RESOLUTION_TIMED_OUT");
/** How long `finish` waits for subscribers to drain before giving up on them. */
export const FLUSH_TIMEOUT_MS = 5000;

export type RunResult = {
  runId: string; status: "succeeded" | "failed";
  /** `error` is a code for the page to turn into text, never a sentence. */
  output?: unknown; error?: ErrorInfo;
  resultMap: ResultMap;
  usage: { durationMs: number; inputTokens: number; outputTokens: number };
};
export type RuntimeDeps = {
  llm: LlmClient; tools: ToolRegistry; skillStore: SkillStore; planCache: PlanCache;
  bus: EventBus; flags: AgentFlags;
  newRunId?: () => string; now?: () => number; log?: (line: string) => void;
  /** Binds model-generated skills; write tools stay forbidden to them even without it. */
  generatedSkillPolicy?: GeneratedSkillPolicy;
  resolveSubmission?: TaskEnv["resolveSubmission"];
};

type RunContext = { runId: string; startedAt: number };
type PlanRunOptions = {
  planningInput?: unknown;
  prepareTaskInput?: (skill: string, deps: readonly DepResult[], context: { runId: string; taskIndex: number }) => Promise<unknown>;
  taskCompletion?: (skill: string, input: unknown) => TaskCompletion | undefined;
};
type Outcome = { status: "succeeded"; output: unknown } | { status: "failed"; error: ErrorInfo };
type Bindings = Record<number, string>;
type Prepared =
  | { ok: true; plan: Plan; bindings: Bindings; skills: SkillSet; entry: TaskResult }
  | { ok: false; entry: TaskResult; error: ErrorInfo };

/** An error whose `info` is already the complete reason the preparation failed. */
class StageError extends Error {
  constructor(readonly info: ErrorInfo) {
    super(englishErrorText(info));
  }
}

/** Runs one stage; any failure becomes a StageError: the stage's `code` around the reason. */
async function stage<T>(code: ErrorCode, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof StageError) throw err;
    // PlanningError and ResolutionError already carry their stage's code.
    if (err instanceof PlanningError || err instanceof ResolutionError) throw new StageError(err.info);
    throw new StageError(wrapError(code, err));
  }
}

/** Settles with `work`, or rejects with StageError(`error`) after `ms`. The timer is cleared either way. */
async function bounded<T>(work: () => Promise<T>, ms: number, error: ErrorInfo): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StageError(error)), ms);
  });
  try {
    return await Promise.race([work(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function failed(error: ErrorInfo): Outcome {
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

  /**
   * `options.planningInput` is shown to the planner and is part of the plan cache key; the tasks never
   * see it. Tasks receive `input` or the per-task input returned by `prepareTaskInput`.
   */
  async runPlan(planName: string, input: unknown, options: PlanRunOptions = {}): Promise<RunResult> {
    const run = this.begin({ plan: planName });
    const resultMap: ResultMap = new Map();
    try {
      const loaded = await this.loadSkills();
      if (!loaded.ok) return await this.finish(run, failed(loaded.error), resultMap);
      const planSkill = loaded.set.plans.get(planName);
      if (!planSkill) return await this.finish(run, failed(errorInfo("PLAN_SKILL_NOT_FOUND", { plan: planName })), resultMap);

      const prepared = await this.preparePlan(run, planName, planSkill, loaded.set, options.planningInput);
      resultMap.set(RESOLVER_TASK_INDEX, prepared.entry);
      if (!prepared.ok) return await this.finish(run, failed(prepared.error), resultMap);

      const executed = await this.executePlan(run, prepared, input, options);
      for (const [index, result] of executed) resultMap.set(index, result);
      return await this.finish(run, this.planOutcome(prepared, planSkill, resultMap), resultMap);
    } catch (err) {
      return this.finish(run, failed(wrapError("RUN_CRASHED", err)), resultMap);
    }
  }

  async runSingleTask(skillName: string, input: unknown, history?: ChatMessage[]): Promise<RunResult> {
    const run = this.begin({ skill: skillName });
    const resultMap: ResultMap = new Map();
    try {
      const loaded = await this.loadSkills();
      if (!loaded.ok) return await this.finish(run, failed(loaded.error), resultMap);
      const skill = loaded.set.steps.get(skillName);
      if (!skill) return await this.finish(run, failed(errorInfo("STEP_SKILL_NOT_FOUND", { skill: skillName })), resultMap);

      const result = await runTask(
        {
          runId: run.runId,
          taskIndex: SINGLE_TASK_INDEX,
          title: skill.name,
          skill,
          guidance: skill.prompt,
          knowledge: loaded.set.knowledge,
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
          : failed(result.error ?? errorInfo("TASK_FAILED"));
      return await this.finish(run, outcome, resultMap);
    } catch (err) {
      return this.finish(run, failed(wrapError("RUN_CRASHED", err)), resultMap);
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

  private async loadSkills(): Promise<{ ok: true; set: SkillSet } | { ok: false; error: ErrorInfo }> {
    let set: SkillSet;
    try {
      set = await this.deps.skillStore.load();
    } catch (err) {
      return { ok: false, error: wrapError("SKILL_LOAD_FAILED", err) };
    }
    const tools = this.deps.tools.list();
    const problems = findSkillProblems(set, tools.map((t) => t.name));
    // Re-checked on every load: a file under generated/ may have been edited since it was resolved.
    for (const step of set.steps.values()) {
      if (step.generated) problems.push(...findGeneratedToolProblems(step, tools, this.deps.generatedSkillPolicy));
    }
    problems.push(...findToolArgProblems(set, tools));
    if (problems.length > 0) return { ok: false, error: errorInfo("SKILL_CONFIG_PROBLEMS", undefined, problems) };
    return { ok: true, set };
  }

  /** Cache lookup, or planning + resolution + saving generated skills + cache write. Never throws. */
  private async preparePlan(
    run: RunContext, planName: string, planSkill: PlanSkill, set: SkillSet, planningInput: unknown,
  ): Promise<Prepared> {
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
        const key = computeCacheKey(planName, set, tools.list(), planningInput);
        const cached = this.usableCachedPlan(await this.readCache(planName, key), set, planSkill);
        if (cached) {
          publish("PLAN_READY", { plan: cached.plan, fromCache: true });
          publish("SKILLS_RESOLVED", { bindings: cached.bindings, generated: [] });
          const output = { bindings: cached.bindings, generated: [], fromCache: true };
          return { ok: true, plan: cached.plan, bindings: cached.bindings, skills: set, entry: entry({ status: "succeeded", output }) };
        }
      }

      const planned = await stage("PLANNING_FAILED", () =>
        bounded(
          async () => {
            if (!set.planning) throw new PlanningError([errorInfo("PLANNING_SKILL_MISSING")]);
            return createPlan({
              planningPrompt: set.planning.prompt, planPrompt: planSkill.prompt, planningInput, taskGraph: planSkill.taskGraph,
            }, { llm });
          },
          STAGE_TIMEOUT_MS,
          PLANNING_TIMEOUT_ERROR,
        ),
      );
      usage.inputTokens += planned.usage.inputTokens;
      usage.outputTokens += planned.usage.outputTokens;
      const { plan } = planned;
      publish("PLAN_READY", { plan, fromCache: false });

      const resolved = await stage("RESOLUTION_FAILED", () =>
        bounded(
          () =>
            resolveSkills(
              {
                plan, skills: set, tools: tools.list(), outputSkill: planSkill.outputSkill, taskGraph: planSkill.taskGraph,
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

      const reloaded = await stage("RESOLUTION_FAILED", async () => {
        for (const skill of generated) await skillStore.saveGenerated(skill);
        return skillStore.load();
      });
      // The key must come from the reloaded set: the next run's load includes the generated skills.
      const key = computeCacheKey(planName, reloaded, tools.list(), planningInput);
      await this.writeCache(planName, { key, plan, bindings });

      const generatedNames = generated.map((s) => s.name);
      publish("SKILLS_RESOLVED", { bindings, generated: generatedNames });
      const output = { bindings, generated: generatedNames, fromCache: false };
      return { ok: true, plan, bindings, skills: reloaded, entry: entry({ status: "succeeded", output }) };
    } catch (err) {
      const error = err instanceof StageError ? err.info : wrapError("PLANNING_FAILED", err);
      return { ok: false, entry: entry({ status: "failed", error }), error };
    }
  }

  /** The cache key covers neither the policy nor the bindings, so a hit must pass the dependency rule again. */
  private usableCachedPlan(cached: CachedPlan | null, set: SkillSet, planSkill: PlanSkill): CachedPlan | null {
    if (!cached) return null;
    if (planSkill.taskGraph && (
      validatePlan(cached.plan).length || validateTaskGraph(cached.plan, planSkill.taskGraph).length ||
      Object.keys(cached.bindings).length !== planSkill.taskGraph.length ||
      validateGraphBindings(cached.bindings, planSkill.taskGraph).length
    )) return null;
    const problems = findTaintedDependencyProblems({
      plan: cached.plan, bindings: cached.bindings, ...dependencyInputsOf(set.steps.values()),
      tools: this.deps.tools.list(), policy: this.deps.generatedSkillPolicy,
    });
    if (problems.length === 0) return cached;
    this.warn(`warning: cached plan breaks the generated-skill policy, planning instead: ${problems.map(englishErrorText).join("; ")}`);
    return null;
  }

  /** A cache read error is a miss; an unusable plan name stays an explicit failure. */
  private async readCache(planName: string, key: string): Promise<CachedPlan | null> {
    try {
      return await this.deps.planCache.get(planName, key);
    } catch (err) {
      if (err instanceof InvalidPlanNameError) throw new StageError(wrapError("PLAN_CACHE_READ_FAILED", err));
      this.warn(`warning: plan cache read failed, planning instead: ${errorDetail(err)}`);
      return null;
    }
  }

  /** A cache write error is logged and the run goes on; an unusable plan name stays an explicit failure. */
  private async writeCache(planName: string, value: CachedPlan): Promise<void> {
    try {
      await this.deps.planCache.set(planName, value);
    } catch (err) {
      if (err instanceof InvalidPlanNameError) throw new StageError(wrapError("PLAN_CACHE_WRITE_FAILED", err));
      this.warn(`warning: plan cache write failed, continuing without caching: ${errorDetail(err)}`);
    }
  }

  /** Runs tasks 1..n through the scheduler; results are keyed in index order and carry plan titles. */
  private async executePlan(
    run: RunContext,
    prepared: Extract<Prepared, { ok: true }>,
    input: unknown,
    { prepareTaskInput, taskCompletion }: PlanRunOptions,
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
      const taskInput = prepareTaskInput ? await prepareTaskInput(skill.name, deps, { runId: run.runId, taskIndex: task.index }) : input;
      return runTask(
        {
          runId: run.runId,
          taskIndex: task.index,
          title: task.title,
          skill,
          guidance: skill.prompt,
          knowledge: skills.knowledge,
          instruction: task.instruction,
          input: taskInput,
          completion: taskCompletion?.(skill.name, taskInput),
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
    if (!outputTask) return failed(errorInfo("NO_TASK_FOR_OUTPUT_SKILL", { skill: planSkill.outputSkill }));
    const result = resultMap.get(outputTask.index);
    if (result?.status === "succeeded") return { status: "succeeded", output: result.output };
    return failed(result?.error ?? errorInfo("TASK_HAS_NO_RESULT", { index: outputTask.index }));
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
    const { llm, tools, bus, resolveSubmission } = this.deps;
    return { llm, tools, bus, resolveSubmission, now: this.now };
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
      error: errorInfo("TASK_SKILL_NOT_FOUND", { index: task.index, skill: skillName ?? "" }),
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      steps: 0,
    };
  }
}
