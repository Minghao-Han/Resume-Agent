"use client";

import { useState } from "react";
import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import { useT } from "@/components/I18nProvider";
import { errorText, type ErrorInfo } from "@/lib/errors";
import {
  activityRows, activitySummary, liveStatusLine, prettyArgs, type ActivityPhrases, type ActivityRow, type ActivityStatus,
} from "@/lib/inlineActivity";
import type { RunOutcome, RunView } from "@/lib/runView";

type SummaryView = RunView<RunOutcome & { error?: ErrorInfo; usage?: { durationMs: number }; tasks?: Array<{ steps: number }> }>;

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
    <ChevronRight
      aria-hidden
      className={cn("size-3.5 shrink-0 self-center transition-transform motion-reduce:transition-none", open && "rotate-90")}
    />
  );
}

function Dot({ status, live }: { status: ActivityStatus | "thinking"; live: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute -left-[1.2rem] top-[5px] size-[7px] rounded-full",
        status === "failed" && "bg-destructive",
        status === "running" && "bg-primary",
        status === "succeeded" && "bg-success",
        status === "thinking" && "bg-border",
        status === "running" && live && "motion-safe:animate-pulse",
      )}
    />
  );
}

function ToolRow({ row, live }: { row: Extract<ActivityRow, { kind: "tool" }>; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <li className="relative min-w-0">
      <Dot status={row.status} live={live} />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full min-w-0 items-baseline gap-1 rounded-sm text-left text-foreground/80 transition-colors hover:text-foreground"
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          {row.label}
          {row.arg !== null && <code className="ml-1 font-mono text-muted-foreground">{row.arg}</code>}
          {row.status === "failed" && <span className="ml-1 text-destructive">{t("chat.activity.toolFailed")}</span>}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="mt-1 max-h-40 overflow-y-auto overflow-x-hidden rounded-md bg-muted px-2 py-1.5 font-mono text-[11px] leading-snug text-muted-foreground">
          {row.args !== "" && (
            <>
              <div className="text-muted-foreground/70">{t("chat.activity.args")}</div>
              <pre className="whitespace-pre-wrap wrap-anywhere">{prettyArgs(row.args)}</pre>
            </>
          )}
          {row.result !== null && (
            <>
              <div className={cn("text-muted-foreground/70", row.args !== "" && "mt-1")}>{t("chat.activity.result")}</div>
              <pre className={cn("whitespace-pre-wrap wrap-anywhere", row.status === "failed" && "text-destructive")}>
                {row.result === "" ? t("chat.activity.emptyResult") : row.result}
              </pre>
            </>
          )}
          {row.args === "" && row.result === null && <div className="text-muted-foreground/70">{t("chat.activity.noArgs")}</div>}
        </div>
      )}
    </li>
  );
}

/** A run's steps inline in a chat, Claude-web style: one quiet line that expands into a timeline. */
export function InlineActivity({ view, phrases, live, connectionLost = false }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rows = activityRows(view, phrases, t);
  const summary = live ? null : activitySummary(view, connectionLost, t);

  return (
    <div className="w-full min-w-0 text-sm">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "flex min-w-0 items-baseline gap-2 rounded-md py-0.5 text-left text-muted-foreground transition-colors hover:text-foreground",
            summary?.failed && "text-destructive hover:text-destructive",
          )}
        >
          {live && (
            <span aria-hidden className="size-2 shrink-0 self-center rounded-full bg-primary motion-safe:animate-pulse" />
          )}
          <span aria-live={live ? "polite" : undefined} className="min-w-0 wrap-anywhere">
            {live ? liveStatusLine(view, phrases, t) : summary?.text}
          </span>
          <Chevron open={open} />
        </button>
        {live && <span className="shrink-0 text-xs text-muted-foreground/70">{t("chat.activity.stayHint")}</span>}
      </div>
      {open && (
        <ol className="ml-1 mt-2 flex min-w-0 flex-col gap-2 border-l pl-4 text-xs">
          {rows.length === 0 && <li className="text-muted-foreground">{t("chat.activity.noSteps")}</li>}
          {rows.map((row) =>
            row.kind === "thinking" ? (
              <li key={row.key} className="relative min-w-0 whitespace-pre-wrap wrap-anywhere text-muted-foreground italic">
                <Dot status="thinking" live={live} />
                {row.text}
              </li>
            ) : (
              <ToolRow key={row.key} row={row} live={live} />
            ),
          )}
          {summary?.error && (
            <li className="relative min-w-0 wrap-anywhere text-destructive">
              <Dot status="failed" live={false} />
              {errorText(t, summary.error)}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
