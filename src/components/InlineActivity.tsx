"use client";

import { useState } from "react";
import {
  activityRows, activitySummary, liveStatusLine, prettyArgs, type ActivityPhrases, type ActivityRow, type ActivityStatus,
} from "@/lib/inlineActivity";
import type { RunOutcome, RunView } from "@/lib/runView";

const STAY_HINT = "请勿离开页面";

type SummaryView = RunView<RunOutcome & { error?: string; usage?: { durationMs: number }; tasks?: Array<{ steps: number }> }>;

type Props = {
  view: SummaryView;
  phrases: ActivityPhrases;
  /** true while the run is streaming: one live line; false once it finished: a collapsed summary line. */
  live: boolean;
  /** The stream broke off before RUN_FINISHED. */
  connectionLost?: boolean;
};

function Chevron({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
    >
      ›
    </span>
  );
}

function Dot({ status, live }: { status: ActivityStatus | "thinking"; live: boolean }) {
  const color =
    status === "failed" ? "bg-red-500" :
    status === "running" ? "bg-blue-500" :
    status === "thinking" ? "bg-neutral-300 dark:bg-neutral-600" : "bg-neutral-400 dark:bg-neutral-500";
  const pulse = status === "running" && live ? "motion-safe:animate-pulse" : "";
  return <span aria-hidden className={`absolute -left-4 top-[5px] h-[7px] w-[7px] rounded-full ${color} ${pulse}`} />;
}

function ToolRow({ row, live }: { row: Extract<ActivityRow, { kind: "tool" }>; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="relative min-w-0">
      <Dot status={row.status} live={live} />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full min-w-0 items-baseline gap-1 text-left hover:text-neutral-800 dark:hover:text-neutral-200"
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          {row.label}
          {row.arg !== null && <code className="ml-1 font-mono text-neutral-600 dark:text-neutral-300">{row.arg}</code>}
          {row.status === "failed" && <span className="ml-1 text-red-600 dark:text-red-400">· 出错</span>}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="mt-1 max-h-40 overflow-y-auto overflow-x-hidden rounded bg-neutral-50 px-2 py-1.5 font-mono text-[11px] leading-snug text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
          {row.args !== "" && (
            <>
              <div className="text-neutral-400">参数</div>
              <pre className="whitespace-pre-wrap wrap-anywhere">{prettyArgs(row.args)}</pre>
            </>
          )}
          {row.result !== null && (
            <>
              <div className={`text-neutral-400 ${row.args !== "" ? "mt-1" : ""}`}>结果</div>
              <pre className={`whitespace-pre-wrap wrap-anywhere ${row.status === "failed" ? "text-red-600 dark:text-red-400" : ""}`}>
                {row.result === "" ? "(空)" : row.result}
              </pre>
            </>
          )}
          {row.args === "" && row.result === null && <div className="text-neutral-400">(无参数)</div>}
        </div>
      )}
    </li>
  );
}

/** A run's steps inline in a chat, Claude-web style: one quiet line that expands into a timeline. */
export function InlineActivity({ view, phrases, live, connectionLost = false }: Props) {
  const [open, setOpen] = useState(false);
  const rows = activityRows(view, phrases);
  const summary = live ? null : activitySummary(view, connectionLost);
  const headerTone = summary?.failed ? "text-red-600 dark:text-red-400" : "text-neutral-500 dark:text-neutral-400";

  return (
    <div className="w-full min-w-0 px-1 text-xs">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={`flex min-w-0 items-baseline gap-1.5 text-left hover:text-neutral-800 dark:hover:text-neutral-200 ${headerTone}`}
        >
          {live && (
            <span
              aria-hidden
              className="inline-block h-1.5 w-1.5 shrink-0 translate-y-[-1px] rounded-full bg-current motion-safe:animate-pulse"
            />
          )}
          <span aria-live={live ? "polite" : undefined} className="min-w-0 wrap-anywhere">
            {live ? liveStatusLine(view, phrases) : summary?.text}
          </span>
          <Chevron open={open} />
        </button>
        {live && <span className="shrink-0 text-neutral-400 dark:text-neutral-500">{STAY_HINT}</span>}
      </div>
      {open && (
        <ol className="ml-[3px] mt-1.5 flex min-w-0 flex-col gap-1.5 border-l border-neutral-200 pl-3 text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
          {rows.length === 0 && <li className="text-neutral-400">还没有步骤</li>}
          {rows.map((row) =>
            row.kind === "thinking" ? (
              <li key={row.key} className="relative min-w-0 whitespace-pre-wrap wrap-anywhere text-neutral-400 dark:text-neutral-500">
                <Dot status="thinking" live={live} />
                {row.text}
              </li>
            ) : (
              <ToolRow key={row.key} row={row} live={live} />
            ),
          )}
          {summary?.error && (
            <li className="relative min-w-0 wrap-anywhere text-red-600 dark:text-red-400">
              <Dot status="failed" live={false} />
              {summary.error}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
