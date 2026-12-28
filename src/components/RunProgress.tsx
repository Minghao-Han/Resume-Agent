"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { Check, ChevronDown, Loader2, Minus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { phaseLabel, type RunOutcome, type RunView, type StepEntry, type TaskView } from "@/lib/runView";
import {
  isTaskExpanded, modelTierLabel, runInProgress, taskProgress, taskStatusLabel, taskUsageText,
} from "@/lib/generatePageView";

const STAY_HINT = "请勿离开页面（离开不会停止运行，但本次结果会丢失）";
const LOST_NOTE = "连接中断，以下是中断前的进度";

function Entry({ entry }: { entry: StepEntry }) {
  if (entry.kind === "thinking") {
    return (
      <div className="whitespace-pre-wrap text-muted-foreground">
        <span className="mr-1 opacity-70">思考</span>
        {entry.text}
      </div>
    );
  }
  if (entry.kind === "tool") {
    return (
      <div>
        <div>
          调用 <code className="rounded bg-muted px-1 font-mono">{entry.tool}</code>
        </div>
        {entry.text && <pre className="whitespace-pre-wrap break-all font-mono text-muted-foreground">{entry.text}</pre>}
      </div>
    );
  }
  return (
    <div className={entry.isError ? "text-destructive" : "text-muted-foreground"}>
      <span className="mr-1 opacity-70">结果</span>
      <pre className="inline whitespace-pre-wrap break-all font-mono">{entry.text}</pre>
    </div>
  );
}

/** The round marker in front of a task: check when done, spinner while active, number while waiting. */
function StatusMark({ task, live }: { task: TaskView; live: boolean }) {
  const { status } = task;
  return (
    <span
      className={cn(
        "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] tabular-nums",
        status === "succeeded" && "border-success bg-success text-white",
        status === "running" && "border-primary text-primary",
        status === "failed" && "border-destructive bg-destructive text-white",
        (status === "pending" || status === "skipped") && "text-muted-foreground",
      )}
    >
      {status === "succeeded" && <Check className="size-3" aria-hidden />}
      {status === "failed" && <X className="size-3" aria-hidden />}
      {status === "skipped" && <Minus className="size-3" aria-hidden />}
      {/* A run whose connection dropped is no longer advancing, so its active task stops spinning. */}
      {status === "running" && (live ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <span aria-hidden>{task.index}</span>)}
      {status === "pending" && <span aria-hidden>{task.index}</span>}
      <span className="sr-only">{taskStatusLabel(status)}</span>
    </span>
  );
}

function TaskRow({ task, expanded, live, onToggle }: { task: TaskView; expanded: boolean; live: boolean; onToggle: () => void }) {
  const usage = taskUsageText(task);
  const detailsId = useId();
  const hasEntries = task.entries.length > 0;
  const hasMeta = Boolean(task.skill || task.modelTier || task.generated || usage);
  return (
    <li className="text-sm">
      <button
        type="button"
        className="flex w-full gap-3 rounded-md py-1.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={hasEntries ? detailsId : undefined}
      >
        <StatusMark task={task} live={live} />
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block break-words",
              task.status === "running" && "font-medium",
              task.status === "pending" && "text-muted-foreground",
              task.status === "skipped" && "text-muted-foreground line-through",
            )}
          >
            {task.title}
          </span>
          {hasMeta && (
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              {task.skill && <span className="font-mono">{task.skill}</span>}
              {task.modelTier && <span>{modelTierLabel(task.modelTier)}</span>}
              {task.generated && (
                <Badge variant="outline" className="border-warning/50 px-1.5 py-0 text-warning">新生成</Badge>
              )}
              {usage && <span className="tabular-nums">{usage}</span>}
            </span>
          )}
        </span>
        {hasEntries && (
          <ChevronDown
            className={cn("mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
            aria-hidden
          />
        )}
      </button>
      {task.error && (
        <div className={cn("ml-8 text-xs", task.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
          {task.error}
        </div>
      )}
      {expanded && hasEntries && (
        <div id={detailsId} className="mb-1 ml-8 mt-1 flex flex-col gap-1.5 border-l pl-3 text-xs">
          {task.entries.map((entry) => (
            <Entry key={entry.seq} entry={entry} />
          ))}
        </div>
      )}
    </li>
  );
}

/** The progress panel of /generate and /experience. `connectionLost`: the stream broke off before RUN_FINISHED. */
export function RunProgress({ view, connectionLost = false }: { view: RunView<RunOutcome>; connectionLost?: boolean }) {
  // Only the tasks the user expanded or collapsed by hand; the page remounts this per run.
  const [userChoice, setUserChoice] = useState<Record<number, boolean>>({});
  if (view.phase === "idle") return null;
  const live = runInProgress(view) && !connectionLost;
  const failed = view.phase === "done" && view.result?.status !== "succeeded";
  const progress = taskProgress(view);

  return (
    <div className="max-h-[50%] shrink-0 overflow-y-auto rounded-lg border bg-card p-4 text-sm">
      <div className="flex items-center gap-2">
        <span className={cn("font-medium", failed && "text-destructive")} aria-live="polite">{phaseLabel(view)}</span>
        {view.fromCache && <Badge variant="secondary" className="font-normal">流程来自缓存</Badge>}
        {progress && (
          <span className="ml-auto text-muted-foreground tabular-nums">
            {progress.finished} / {progress.total}
          </span>
        )}
      </div>
      {progress && (
        <Progress
          value={(progress.finished / progress.total) * 100}
          className="mt-3 h-1.5"
          aria-label="任务进度"
        />
      )}
      {live && <div className="mt-2 text-xs text-muted-foreground">{STAY_HINT}</div>}
      {connectionLost && <div className="mt-2 text-xs text-destructive">{LOST_NOTE}</div>}
      {view.tasks.length > 0 && (
        <ol className="mt-3 space-y-1">
          {view.tasks.map((task) => (
            <TaskRow
              key={task.index}
              task={task}
              live={live}
              expanded={isTaskExpanded(task, userChoice)}
              onToggle={() => setUserChoice((c) => ({ ...c, [task.index]: !isTaskExpanded(task, c) }))}
            />
          ))}
        </ol>
      )}
    </div>
  );
}
