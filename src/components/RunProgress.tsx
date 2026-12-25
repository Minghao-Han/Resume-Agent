"use client";

import { useState } from "react";
import { phaseLabel, type RunOutcome, type RunView, type StepEntry, type TaskView } from "@/lib/runView";
import { isTaskExpanded, modelTierLabel, runInProgress, taskStatusLabel, taskUsageText } from "@/lib/generatePageView";

const STAY_HINT = "请勿离开页面(离开不会停止运行,但本次结果会丢失)";
const LOST_NOTE = "连接中断,以下是中断前的进度";

const BADGE_CLASS: Record<TaskView["status"], string> = {
  pending: "text-neutral-500",
  running: "text-blue-600 dark:text-blue-400",
  succeeded: "text-green-600 dark:text-green-400",
  failed: "text-red-600 dark:text-red-400",
  skipped: "text-neutral-500",
};

function Entry({ entry }: { entry: StepEntry }) {
  if (entry.kind === "thinking") {
    return (
      <div className="whitespace-pre-wrap text-neutral-500">
        <span className="mr-1 text-neutral-400">思考</span>
        {entry.text}
      </div>
    );
  }
  if (entry.kind === "tool") {
    return (
      <div>
        <div className="text-neutral-600 dark:text-neutral-300">
          调用 <code className="font-mono">{entry.tool}</code>
        </div>
        {entry.text && <pre className="whitespace-pre-wrap break-all font-mono text-neutral-500">{entry.text}</pre>}
      </div>
    );
  }
  return (
    <div className={entry.isError ? "text-red-600 dark:text-red-400" : "text-neutral-500"}>
      <span className="mr-1 text-neutral-400">结果</span>
      <pre className="inline whitespace-pre-wrap break-all font-mono">{entry.text}</pre>
    </div>
  );
}

function TaskRow({ task, expanded, live, onToggle }: { task: TaskView; expanded: boolean; live: boolean; onToggle: () => void }) {
  const usage = taskUsageText(task);
  return (
    <li className="py-1">
      <button type="button" className="flex w-full items-baseline gap-2 text-left" onClick={onToggle}>
        <span className={`flex w-16 shrink-0 items-center gap-1 text-xs ${BADGE_CLASS[task.status]}`}>
          {task.status === "running" && live && (
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
          )}
          {taskStatusLabel(task.status)}
        </span>
        <span className={`min-w-0 flex-1 truncate ${task.status === "skipped" ? "text-neutral-400 line-through" : ""}`}>
          {task.index}. {task.title}
        </span>
        {task.skill && <span className="shrink-0 font-mono text-xs text-neutral-500">{task.skill}</span>}
        {task.modelTier && <span className="shrink-0 text-xs text-neutral-500">{modelTierLabel(task.modelTier)}</span>}
        {task.generated && (
          <span className="shrink-0 rounded bg-amber-100 px-1 text-xs text-amber-800 dark:bg-amber-900 dark:text-amber-200">新生成</span>
        )}
        {usage && <span className="shrink-0 text-xs text-neutral-500">{usage}</span>}
      </button>
      {task.error && (
        <div className={`ml-[4.5rem] text-xs ${task.status === "failed" ? "text-red-600 dark:text-red-400" : "text-neutral-500"}`}>
          {task.error}
        </div>
      )}
      {expanded && task.entries.length > 0 && (
        <div className="ml-[4.5rem] mt-1 flex flex-col gap-1 text-xs">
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

  return (
    <div className="max-h-[50%] shrink-0 overflow-y-auto rounded border border-neutral-200 p-3 text-sm dark:border-neutral-800">
      <div className="flex items-baseline gap-2">
        <span className={failed ? "font-medium text-red-600 dark:text-red-400" : "font-medium"}>{phaseLabel(view)}</span>
        {view.fromCache && (
          <span className="rounded bg-neutral-100 px-1 text-xs text-neutral-500 dark:bg-neutral-800">流程来自缓存</span>
        )}
        {live && <span className="ml-auto text-xs text-neutral-400">{STAY_HINT}</span>}
      </div>
      {connectionLost && <div className="mt-1 text-xs text-red-600 dark:text-red-400">{LOST_NOTE}</div>}
      {view.tasks.length > 0 && (
        <ul className="mt-2 divide-y divide-neutral-100 dark:divide-neutral-800">
          {view.tasks.map((task) => (
            <TaskRow
              key={task.index}
              task={task}
              live={live}
              expanded={isTaskExpanded(task, userChoice)}
              onToggle={() => setUserChoice((c) => ({ ...c, [task.index]: !isTaskExpanded(task, c) }))}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
