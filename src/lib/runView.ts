// Pure reducer from run wire events to the progress view shared by /generate and /experience.
import { z } from "zod";
import { errorInfoSchema, type ErrorInfo } from "./errors";
import { generationResultSchema, type GenerationResult, type WireEvent } from "./generationEvents";
import type { Translate } from "./i18n/translate";

export type ModelTier = "fast" | "standard" | "strong";
/** What the progress panel needs from a run's final result; each page has its own full result shape. */
export type RunOutcome = { status: "succeeded" | "failed"; error?: ErrorInfo };

export type StepEntry = { seq: number; kind: "thinking" | "tool" | "observation"; text: string; tool?: string; isError?: boolean };

export type TaskView = {
  index: number; title: string; skill: string; generated: boolean; modelTier?: ModelTier;
  status: "pending" | "running" | "succeeded" | "failed" | "skipped";
  error?: ErrorInfo; entries: StepEntry[]; durationMs?: number; inputTokens?: number; outputTokens?: number;
};

export type RunView<R extends RunOutcome = GenerationResult> = {
  phase: "idle" | "planning" | "resolving" | "running" | "done";
  fromCache: boolean | null; tasks: TaskView[]; result: R | null; lastSeq: number;
};

export const initialRunView: RunView<never> = { phase: "idle", fromCache: null, tasks: [], result: null, lastSeq: 0 };

const runStartedSchema = z.union([z.object({ plan: z.string() }), z.object({ skill: z.string() })]);
const planReadySchema = z.object({
  plan: z.object({ tasks: z.array(z.object({ index: z.number().int(), title: z.string() })) }),
  fromCache: z.boolean(),
});
const skillsResolvedSchema = z.object({ bindings: z.record(z.string(), z.string()), generated: z.array(z.string()) });
const taskStartedSchema = z.object({
  title: z.string(), skill: z.string(), modelTier: z.enum(["fast", "standard", "strong"]).optional(),
});
const thinkingSchema = z.object({ text: z.string() });
const toolInvokedSchema = z.object({ tool: z.string(), args: z.string().optional() });
const toolObservationSchema = z.object({ tool: z.string(), isError: z.boolean(), result: z.string().optional() });
const taskCompletedSchema = z.object({
  status: z.enum(["succeeded", "failed", "skipped"]),
  error: errorInfoSchema.optional(),
  durationMs: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
});

function newTask(index: number, title: string, skill = ""): TaskView {
  return { index, title, skill, generated: false, status: "pending", entries: [] };
}

/** Replaces task `index` with `change(task)`; returns null when the run has no such task. */
function updateTask(view: RunView<RunOutcome>, index: number | undefined, change: (task: TaskView) => TaskView): TaskView[] | null {
  const at = view.tasks.findIndex((t) => t.index === index);
  if (at === -1) return null;
  return view.tasks.map((task, i) => (i === at ? change(task) : task));
}

function addEntry(view: RunView<RunOutcome>, event: WireEvent, entry: Omit<StepEntry, "seq">): TaskView[] | null {
  return updateTask(view, event.taskIndex, (task) => ({ ...task, entries: [...task.entries, { seq: event.seq, ...entry }] }));
}

/** The next view, or null when the event does not apply (wrong data shape, unknown task). */
function apply<R extends RunOutcome>(view: RunView<R>, event: WireEvent, resultSchema: z.ZodType<R>): RunView<R> | null {
  const next = (fields: Partial<RunView<R>>): RunView<R> => ({ ...view, ...fields, lastSeq: event.seq });
  const withTasks = (tasks: TaskView[] | null, fields: Partial<RunView<R>> = {}) => (tasks ? next({ ...fields, tasks }) : null);

  switch (event.type) {
    case "RUN_STARTED": {
      const data = runStartedSchema.safeParse(event.data);
      if (!data.success) return null;
      // A single-task run has no planning stage.
      const phase = "plan" in data.data ? "planning" : "running";
      return { ...initialRunView, phase, lastSeq: event.seq };
    }
    case "PLAN_READY": {
      const data = planReadySchema.safeParse(event.data);
      if (!data.success) return null;
      const tasks = [...data.data.plan.tasks].sort((a, b) => a.index - b.index).map((t) => newTask(t.index, t.title));
      return next({ phase: "resolving", fromCache: data.data.fromCache, tasks });
    }
    case "SKILLS_RESOLVED": {
      const data = skillsResolvedSchema.safeParse(event.data);
      if (!data.success) return null;
      const { bindings, generated } = data.data;
      const tasks = view.tasks.map((task) => {
        const skill = bindings[String(task.index)] ?? "";
        return { ...task, skill, generated: skill !== "" && generated.includes(skill) };
      });
      return next({ phase: "running", tasks });
    }
    case "TASK_STARTED": {
      const data = taskStartedSchema.safeParse(event.data);
      if (!data.success || event.taskIndex === undefined) return null;
      const { skill, title, modelTier } = data.data;
      const tier = modelTier === undefined ? {} : { modelTier };
      const known = updateTask(view, event.taskIndex, (task) => ({ ...task, skill: skill || task.skill, ...tier, status: "running" }));
      // A single-task run has no plan: its task first appears here.
      const tasks = known ?? [...view.tasks, { ...newTask(event.taskIndex, title, skill), ...tier, status: "running" as const }]
        .sort((a, b) => a.index - b.index);
      return next({ phase: "running", tasks });
    }
    case "AGENT_THINKING": {
      const data = thinkingSchema.safeParse(event.data);
      return data.success ? withTasks(addEntry(view, event, { kind: "thinking", text: data.data.text })) : null;
    }
    case "TOOL_INVOKED": {
      const data = toolInvokedSchema.safeParse(event.data);
      if (!data.success) return null;
      return withTasks(addEntry(view, event, { kind: "tool", tool: data.data.tool, text: data.data.args ?? "" }));
    }
    case "TOOL_OBSERVATION": {
      const data = toolObservationSchema.safeParse(event.data);
      if (!data.success) return null;
      const { tool, isError, result } = data.data;
      return withTasks(addEntry(view, event, { kind: "observation", tool, isError, text: result ?? "" }));
    }
    case "TASK_COMPLETED": {
      const data = taskCompletedSchema.safeParse(event.data);
      if (!data.success) return null;
      const { status, error, durationMs, inputTokens, outputTokens } = data.data;
      return withTasks(updateTask(view, event.taskIndex, (task) => {
        const done: TaskView = { ...task, status, durationMs, inputTokens, outputTokens, error };
        if (error === undefined) delete done.error;
        return done;
      }));
    }
    case "RUN_FINISHED": {
      const data = resultSchema.safeParse(event.data);
      return data.success ? next({ phase: "done", result: data.data }) : null;
    }
  }
}

/** A pure reducer whose RUN_FINISHED result must match `resultSchema`. It returns `view` itself for events
 *  it ignores (stale seq, wrong data shape, unknown task). RUN_STARTED skips the seq check: seq restarts at
 *  1 for every run. */
export function createRunViewReducer<R extends RunOutcome>(
  resultSchema: z.ZodType<R>,
): (view: RunView<R>, event: WireEvent) => RunView<R> {
  return (view, event) => {
    if (event.type !== "RUN_STARTED" && event.seq <= view.lastSeq) return view;
    return apply(view, event, resultSchema) ?? view;
  };
}

/** The reducer of the /generate page. */
export const reduceRunView = createRunViewReducer(generationResultSchema);

/** The status line text of the progress panel (docs/design/frontend.md §3.3). */
export function phaseLabel(view: RunView<RunOutcome>, t: Translate): string {
  switch (view.phase) {
    case "idle": return "";
    case "planning": return t("run.phase.planning");
    case "resolving": return t("run.phase.resolving");
    case "running": return t("run.phase.running");
    case "done": return t(view.result?.status === "succeeded" ? "run.phase.succeeded" : "run.phase.failed");
  }
}
