"use client";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode, WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useT } from "@/components/I18nProvider";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { compileTypstSvg } from "@/lib/typstClient";

export type TypstCompileInfo = {
  pageCount: number;
  error: string | null;
  width?: number;
  height?: number;
};

type Props = {
  source: string;
  className?: string;
  onCompiled?: (info: TypstCompileInfo) => void;
  debounceMs?: number;
  /**
   * Center the page horizontally within the scroll area instead of pinning
   * it to the left — useful when the container is deliberately wider than
   * the page itself. Deliberately horizontal-only: vertically centering an
   * `overflow-auto` flex container clips whatever overflows above center
   * with no way to scroll up to it, cutting off the top of a tall page.
   */
  centered?: boolean;
  /** Use the scroll area's width as the 100% zoom level. */
  fitWidth?: boolean;
  /** Extra content at the right end of the zoom toolbar, e.g. a page-count badge. */
  toolbarHost?: HTMLElement | null;
  toolbarEnd?: ReactNode;
};

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

export function TypstPreview({ source, className, onCompiled, debounceMs = 300, centered = false, fitWidth = false, toolbarEnd, toolbarHost }: Props) {
  const t = useT();
  const [svg, setSvg] = useState("");
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState(1);

  const containerRef = useRef<HTMLDivElement>(null);

  const onCompiledRef = useRef(onCompiled);
  useEffect(() => {
    onCompiledRef.current = onCompiled;
  });

  const generationRef = useRef(0);
  const dragRef = useRef({ dragging: false, startX: 0, startY: 0, startScrollLeft: 0, startScrollTop: 0 });

  useEffect(() => {
    const generation = ++generationRef.current;
    const handle = setTimeout(async () => {
      try {
        const { svg: compiled, pageCount, width, height } = await compileTypstSvg(source);
        if (generationRef.current !== generation) return;
        setSvg(compiled);
        setSize({ width, height });
        setError(null);
        onCompiledRef.current?.({ pageCount, error: null, width, height });
      } catch (err) {
        if (generationRef.current !== generation) return;
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        onCompiledRef.current?.({ pageCount: 0, error: message });
      }
    }, debounceMs);
    return () => clearTimeout(handle);
  }, [source, debounceMs]);

  function resetView() {
    setScale(1);
    containerRef.current?.scrollTo({ top: 0, left: 0 });
  }

  // Plain wheel scrolls the page stack natively (up/down through pages, or
  // sideways when zoomed in). Ctrl/Cmd+wheel zooms instead, like a PDF viewer.
  function onWheel(e: ReactWheelEvent<HTMLDivElement>) {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setScale((s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s * (e.deltaY < 0 ? 1.1 : 0.9))));
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    const el = containerRef.current;
    if (!el) return;
    dragRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: el.scrollLeft,
      startScrollTop: el.scrollTop,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const el = containerRef.current;
    if (!dragRef.current.dragging || !el) return;
    el.scrollLeft = dragRef.current.startScrollLeft - (e.clientX - dragRef.current.startX);
    el.scrollTop = dragRef.current.startScrollTop - (e.clientY - dragRef.current.startY);
  }

  function onPointerUp() {
    dragRef.current.dragging = false;
  }

  const hasPage = svg !== "";

  const toolbar = (
    <div className={cn("flex shrink-0 items-center gap-1 text-sm", toolbarHost ? "flex-wrap border-t pt-2" : "border-b px-3 py-1.5")}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("preview.zoomOut")}
        disabled={scale <= MIN_SCALE}
        onClick={() => setScale((s) => Math.max(MIN_SCALE, s * 0.8))}
      >
        <Minus />
      </Button>
      <span className="w-12 text-center text-xs tabular-nums text-muted-foreground">{Math.round(scale * 100)}%</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("preview.zoomIn")}
        disabled={scale >= MAX_SCALE}
        onClick={() => setScale((s) => Math.min(MAX_SCALE, s * 1.2))}
      >
        <Plus />
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={resetView}>
        <RotateCcw /> {t("preview.resetView")}
      </Button>
      {toolbarHost === undefined && (
        <span className="ml-auto min-w-0 truncate pl-2 text-xs text-muted-foreground">
          {t("preview.hint")}
        </span>
      )}
      {toolbarEnd}
    </div>
  );

  return (
    <div className={cn("flex flex-col", className)}>
      {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbarHost === undefined && toolbar}
      {error && (
        // Outside the pannable area on purpose: that area captures the pointer for dragging,
        // which would get in the way of selecting and copying the compiler's message.
        <div
          role="alert"
          className="mx-4 mt-4 max-h-48 shrink-0 overflow-auto rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
        >
          <div className="font-medium text-destructive">{t("preview.error.title")}</div>
          <pre className="mt-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">{error}</pre>
          <p className="mt-2 text-muted-foreground">
            {hasPage ? t("preview.error.hintWithPage") : t("preview.error.hint")}
          </p>
        </div>
      )}
      <div
        ref={containerRef}
        className={cn(
          "relative min-h-0 flex-1 cursor-grab touch-none overflow-auto bg-muted/50 active:cursor-grabbing",
          centered && "flex justify-center",
        )}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        {hasPage ? (
          <div
            style={fitWidth ? { width: `${scale * 100}%` } : { width: size.width * scale, height: size.height * scale }}
            className={fitWidth ? undefined : toolbarHost === undefined ? "p-4" : "px-4"}
          >
            <div
              style={fitWidth ? undefined : {
                width: size.width,
                height: size.height,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
              // The sheet is paper: it stays white in dark mode too, like the PDF it previews.
              className={cn("shadow-md ring-1 ring-border/60 transition-opacity", fitWidth && "[&>svg]:block [&>svg]:h-auto [&>svg]:w-full", error && "opacity-50")}
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        ) : (
          !error && (
            <div className="w-full max-w-xl p-4" role="status" aria-label={t("preview.loading")}>
              <div className="aspect-[210/297] w-full space-y-6 rounded-sm bg-white p-10 shadow-md ring-1 ring-border/60 [&_[data-slot=skeleton]]:bg-stone-200">
                <Skeleton className="mx-auto h-6 w-40" />
                <Skeleton className="mx-auto h-3 w-64" />
                {[0, 1, 2].map((block) => (
                  <div key={block} className="space-y-2">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-3 w-11/12" />
                    <Skeleton className="h-3 w-4/5" />
                  </div>
                ))}
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}
