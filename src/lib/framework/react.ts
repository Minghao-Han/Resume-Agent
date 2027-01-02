import { z } from "zod";
import { englishErrorText, errorDetail, errorInfo, type ErrorInfo } from "../errors";
import type { AgentEventType, EventBus } from "./events";
import { HookChain, SUBMIT_RESULT, truncateHook, whitelistHook, type ToolCall, type ToolHook } from "./hooks";
import { validatorFromJsonSchema } from "./jsonSchema";
import { createKnowledgeTool, readReferencedGuides } from "./knowledgeTool";
import { assistantMessage, FRAMEWORK_SYSTEM_PROMPT, type LlmClient, type LlmMessage, type LlmResponse, type LlmSession, type LlmToolCall } from "./llm";
import type { SkillSet, StepSkill } from "./skill";
import { TaskFailure, ToolRegistry, type ToolContext } from "./tool";
import { applyPinnedArgs, hidePinnedParams } from "./toolArgs";
import type { ChatMessage, DepResult, LlmToolSpec, TaskResult } from "./types";
import { wrapError } from "./wrapError";

export const DEFAULT_TASK_TIMEOUT_MS = 300000;

export type TaskCompletion = { output: unknown; skipModel: boolean; fallback?: () => unknown };

export type TaskRequest = {
  runId: string; taskIndex: number; title: string;
  skill: StepSkill; guidance: string; instruction: string; knowledge?: SkillSet["knowledge"];
  input: unknown; deps: DepResult[]; history?: ChatMessage[]; completion?: TaskCompletion;
};
export type TaskEnv = {
  llm: LlmClient; tools: ToolRegistry; bus: EventBus;
  resolveSubmission?: (skill: StepSkill, output: unknown, ctx: ToolContext) => unknown;
  extraHooks?: ToolHook[]; now?: () => number; timeoutMs?: number;
};

const NO_TOOL_CALL_REMINDER = "Call a tool to continue, or call submit_result to submit the result.";
const STEPS_EXHAUSTED_NOTICE = "You have reached the step limit. Call submit_result now to submit your best result so far.";
const STEPS_EXHAUSTED_ERROR = errorInfo("TASK_STEPS_EXHAUSTED");
const TIMEOUT_ERROR = errorInfo("TASK_TIMED_OUT");

type Outcome = { ok: true; output: unknown } | { ok: false; error: ErrorInfo };
/** `observation` is what the model reads back: a failure is always an English sentence, never a code. */
type CallOutcome = { observation: unknown; isError: boolean; submitted?: unknown };

/** Mutable per-task bookkeeping; `finished` silences a loop that outlived its timeout. */
type TaskState = { finished: boolean; steps: number; inputTokens: number; outputTokens: number };

type Turn = {
  request: TaskRequest;
  env: TaskEnv;
  state: TaskState;
  messages: LlmMessage[];
  ctx: ToolContext;
  validateOutput: z.ZodType;
  publish(type: AgentEventType, data: Record<string, unknown>): void;
};

/** What the model is offered in one step. */
type StepMode = { specs: LlmToolSpec[]; hooks: HookChain; forceTool?: string };

class ModelCallError extends Error {
  constructor(readonly info: ErrorInfo) {
    super(englishErrorText(info));
  }
}

function toJson(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function toToolContent(observation: unknown): string {
  if (typeof observation === "string") return observation;
  try {
    return JSON.stringify(observation) ?? "";
  } catch {
    return String(observation);
  }
}

function projectInput(input: unknown, fields: readonly string[] | undefined): unknown {
  if (!fields || !input || typeof input !== "object" || Array.isArray(input)) return input;
  const values = input as Record<string, unknown>;
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(values, field)).map((field) => [field, values[field]]));
}

function buildMessages(request: TaskRequest, guides: string): LlmMessage[] {
  const guidance = [
    `Task guidance:\n${request.guidance}`,
    ...(guides ? [`Reference guides:\n${guides}`] : []),
    "Before each tool call, first explain in one or two sentences why you are making it.",
  ].join("\n\n");
  const task = [
    `Task instruction:\n${request.instruction}`,
    `Run input:\n${toJson(projectInput(request.input, request.skill.inputFields))}`,
    ...request.deps.flatMap((dep) => {
      const output = projectInput(dep.output, request.skill.dependencyFields);
      if (request.skill.dependencyFields && (!output || typeof output !== "object" || Object.keys(output).length === 0)) return [];
      return [`Result of task ${dep.index} (${dep.title}):\n${toJson(output)}`];
    }),
  ].join("\n\n");
  const system: LlmMessage = { role: "system", content: FRAMEWORK_SYSTEM_PROMPT };
  if (!request.history?.length) {
    return [system, { role: "user", content: `${guidance}\n\n${task}` }];
  }
  return [system, { role: "user", content: guidance }, ...request.history, { role: "user", content: task }];
}

function submitResultSpec(skill: StepSkill): LlmToolSpec {
  return { name: SUBMIT_RESULT, description: "Submit the final result of this task.", parameters: skill.output };
}

function buildToolSpecs(skill: StepSkill, tools: ToolRegistry, names: string[]): LlmToolSpec[] {
  const specs = tools.specs(names).map((spec) => hidePinnedParams(spec, skill.toolArgs?.[spec.name]));
  return [...specs, submitResultSpec(skill)];
}

function makeHooks(allowed: string[], extra: ToolHook[] = []): HookChain {
  return new HookChain([whitelistHook(allowed), ...extra, truncateHook()]);
}

function checkSubmission(args: unknown, turn: Turn): CallOutcome {
  const parsed = turn.validateOutput.safeParse(args);
  if (parsed.success) {
    const resolve = turn.env.resolveSubmission;
    const submitted = resolve ? resolve(turn.request.skill, parsed.data, turn.ctx) : parsed.data;
    return { observation: null, isError: false, submitted };
  }
  return { observation: `The submitted result does not match the required format:\n${z.prettifyError(parsed.error)}`, isError: true };
}

async function handleToolCall(call: LlmToolCall, turn: Turn, hooks: HookChain): Promise<CallOutcome> {
  const fail = (observation: string): CallOutcome => ({ observation, isError: true });
  try {
    if (call.argsError) return fail(englishErrorText(call.argsError));
    const hookCall: ToolCall = { id: call.id, name: call.name, args: call.args };
    const decision = hooks.before(hookCall, turn.ctx);
    if (!decision.allow) return fail(decision.reason);
    if (call.name === SUBMIT_RESULT) return checkSubmission(call.args, turn);
    const tool = turn.env.tools.get(call.name);
    if (!tool) return fail(`Tool ${call.name} is not registered.`);
    const parsed = tool.inputSchema.safeParse(call.args);
    if (!parsed.success) return fail(`Invalid tool arguments:\n${z.prettifyError(parsed.error)}`);
    if (turn.state.finished) return fail(englishErrorText(TIMEOUT_ERROR));
    const result = await tool.execute(parsed.data, turn.ctx);
    return { observation: hooks.after(hookCall, result, turn.ctx), isError: false };
  } catch (err) {
    if (err instanceof TaskFailure) throw err;
    return fail(`Tool call failed: ${errorDetail(err)}`);
  }
}

/** The call with the skill's pinned arguments merged over the model's; events, hooks and the tool all see this. */
function withPinnedArgs(call: LlmToolCall, skill: StepSkill): LlmToolCall {
  const pinned = skill.toolArgs?.[call.name];
  if (!pinned || call.name === SUBMIT_RESULT || call.argsError) return call;
  return { ...call, args: applyPinnedArgs(call.args, pinned) };
}

/** Runs one tool call with its events and tool message; returns the output on a valid submission. */
async function processToolCall(modelCall: LlmToolCall, turn: Turn, hooks: HookChain): Promise<CallOutcome> {
  const call = withPinnedArgs(modelCall, turn.request.skill);
  const isSubmit = call.name === SUBMIT_RESULT;
  if (!isSubmit) turn.publish("TOOL_INVOKED", { tool: call.name, args: call.args });
  const outcome = await handleToolCall(call, turn, hooks);
  if ("submitted" in outcome) return outcome;
  if (isSubmit) turn.publish("TOOL_INVOKED", { tool: call.name, args: call.args });
  turn.publish("TOOL_OBSERVATION", { tool: call.name, isError: outcome.isError, result: outcome.observation });
  turn.messages.push({ role: "tool", toolCallId: call.id, content: toToolContent(outcome.observation) });
  return outcome;
}

/** Calls the model once; returns null if the task already ended (timeout). */
async function callModel(turn: Turn, mode: StepMode): Promise<LlmResponse | null> {
  const { state, env } = turn;
  if (state.finished) return null;
  state.steps += 1;
  let response: LlmResponse;
  try {
    response = await env.llm.complete({
      tier: turn.request.skill.modelTier,
      messages: [...turn.messages],
      tools: mode.specs,
      ...(mode.forceTool ? { forceTool: mode.forceTool } : {}),
    });
  } catch (err) {
    throw new ModelCallError(wrapError("MODEL_CALL_FAILED", err));
  }
  if (state.finished) return null;
  state.inputTokens += response.inputTokens;
  state.outputTokens += response.outputTokens;
  return response;
}

/** One ReAct step. Returns an outcome when the task ends, null to keep going. */
async function runStep(turn: Turn, mode: StepMode): Promise<Outcome | null> {
  const timedOut: Outcome = { ok: false, error: TIMEOUT_ERROR };
  const response = await callModel(turn, mode);
  if (!response) return timedOut;
  if (response.text.trim()) turn.publish("AGENT_THINKING", { text: response.text });
  const { toolCalls } = response;
  turn.messages.push(assistantMessage(response));
  if (toolCalls.length === 0) {
    turn.messages.push({ role: "user", content: NO_TOOL_CALL_REMINDER });
    return null;
  }
  for (const call of toolCalls) {
    if (turn.state.finished) return timedOut;
    const outcome = await processToolCall(call, turn, mode.hooks);
    // Calls after a valid submission are ignored: the task is over.
    if ("submitted" in outcome) return { ok: true, output: outcome.submitted };
  }
  return null;
}

async function runLoop(turn: Omit<Turn, "messages" | "validateOutput" | "ctx">): Promise<Outcome> {
  const { request, env } = turn;
  const { skill } = request;
  try {
    const guides = skill.inlineKnowledge ? await readReferencedGuides(skill.references, request.knowledge) : "";
    const reader = skill.inlineKnowledge ? undefined : createKnowledgeTool(skill.references, request.knowledge);
    let tools = env.tools;
    let names = skill.tools;
    if (reader) {
      tools = new ToolRegistry();
      for (const tool of env.tools.list()) {
        if (tool.name !== reader.name) tools.register(tool);
      }
      tools.register(reader);
      names = [...new Set([...names, reader.name])];
    }
    const full: Turn = {
      ...turn,
      env: { ...env, tools },
      messages: buildMessages(request, guides),
      ctx: { skillName: skill.name, runId: request.runId, taskIndex: request.taskIndex, input: request.input },
      validateOutput: validatorFromJsonSchema(skill.output),
    };
    const normal: StepMode = { specs: buildToolSpecs(skill, tools, names), hooks: makeHooks(names, env.extraHooks) };
    for (let step = 0; step < skill.maxSteps; step++) {
      const outcome = await runStep(full, normal);
      if (outcome) return outcome;
    }
    full.messages.push({ role: "user", content: STEPS_EXHAUSTED_NOTICE });
    const forced: StepMode = {
      specs: [submitResultSpec(skill)],
      hooks: makeHooks([], env.extraHooks),
      forceTool: SUBMIT_RESULT,
    };
    return (await runStep(full, forced)) ?? { ok: false, error: STEPS_EXHAUSTED_ERROR };
  } catch (err) {
    if (err instanceof ModelCallError || err instanceof TaskFailure) return { ok: false, error: err.info };
    return { ok: false, error: wrapError("TASK_CRASHED", err) };
  }
}

/** Races the loop against the timeout; marks the task finished the moment the timer fires. */
async function withTimeout(work: Promise<Outcome>, ms: number, state: TaskState): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => {
      state.finished = true;
      resolve({ ok: false, error: TIMEOUT_ERROR });
    }, ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one step-skill task as a ReAct loop. Never rejects: every failure becomes a failed TaskResult. */
export async function runTask(request: TaskRequest, env: TaskEnv): Promise<TaskResult> {
  const now = env.now ?? Date.now;
  const startedAt = now();
  const state: TaskState = { finished: false, steps: 0, inputTokens: 0, outputTokens: 0 };
  const emit = (type: AgentEventType, data: Record<string, unknown>) =>
    env.bus.publish({ type, runId: request.runId, taskIndex: request.taskIndex, data });
  const publish = (type: AgentEventType, data: Record<string, unknown>) => {
    if (!state.finished) emit(type, data);
  };
  const { skill } = request;
  publish("TASK_STARTED", { title: request.title, skill: skill.name, modelTier: skill.modelTier });

  let session: LlmSession | undefined;
  let outcome: Outcome;
  try {
    if (request.completion?.skipModel) {
      outcome = { ok: true, output: request.completion.output };
    } else {
      session = env.llm.openSession?.();
      const taskEnv = session ? { ...env, llm: session.client } : env;
      outcome = await withTimeout(runLoop({ request, env: taskEnv, state, publish }), env.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS, state);
    }
  } catch (err) {
    outcome = { ok: false, error: wrapError("MODEL_CALL_FAILED", err) };
  } finally {
    session?.close();
  }
  if (!outcome.ok && request.completion?.fallback) {
    outcome = { ok: true, output: request.completion.fallback() };
  }
  state.finished = true;

  const result: TaskResult = {
    status: outcome.ok ? "succeeded" : "failed",
    title: request.title,
    skill: skill.name,
    ...(outcome.ok ? { output: outcome.output } : { error: outcome.error }),
    durationMs: now() - startedAt,
    inputTokens: state.inputTokens,
    outputTokens: state.outputTokens,
    steps: state.steps,
  };
  const { status, error, steps, durationMs, inputTokens, outputTokens } = result;
  // A succeeded task's result travels on this event: a valid submit_result publishes no tool events.
  const output = outcome.ok ? { output: outcome.output } : {};
  emit("TASK_COMPLETED", { status, error, steps, durationMs, inputTokens, outputTokens, ...output });
  return result;
}
