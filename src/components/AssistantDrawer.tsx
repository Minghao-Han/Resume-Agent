"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { ChatPanel, type ChatMessage, type MentionItem } from "./ChatPanel";
import { RunProgress } from "./RunProgress";
import { apiGet } from "@/lib/apiClient";
import {
  assistantOutcome, assistantRequest, parseMentionables, readStoredMessages, reduceAssistantRunView, storedState,
  streamAssistant,
} from "@/lib/assistantChat";
import type { AssistantResult } from "@/lib/assistantResult";
import type { WireEvent } from "@/lib/generationEvents";
import { generateErrorOutcome } from "@/lib/generatePageView";
import { initialRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";
import { toast } from "@/lib/toast";

const STORAGE_KEY = "resume-agent:assistant-drawer";
const POSITION_KEY = "resume-agent:assistant-drawer-y";
const TAB_SIZE = 56; // circle diameter
const PANEL_HEIGHT = 512;
const GAP = 12;
const DRAG_THRESHOLD = 4;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function AssistantDrawer() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sending, setSending] = useState(false);
  const [mentionables, setMentionables] = useState<MentionItem[]>([]);
  const [runView, dispatch] = useReducer(reduceAssistantRunView, initialRunView);
  // Bumped per turn so the progress panel forgets the previous run's expand/collapse choices.
  const [runKey, setRunKey] = useState(0);
  const [connectionLost, setConnectionLost] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [configMissing, setConfigMissing] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  // Vertical position only — horizontally the tab always stays flush against
  // the right edge, so dragging can only slide it up/down along that edge.
  const [y, setY] = useState<number | null>(null);

  const dragRef = useRef({ dragging: false, startY: 0, origY: 0, moved: false });

  useEffect(() => {
    setMessages(readStoredMessages(localStorage.getItem(STORAGE_KEY)));
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (loaded) localStorage.setItem(STORAGE_KEY, storedState(messages));
  }, [loaded, messages]);

  // Leaving the app stops reading the stream; the server finishes the run.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Re-fetch on every open so skills added or removed (by the drawer or by hand) show up without a reload.
  useEffect(() => {
    if (!open) return;
    apiGet<unknown>("/api/assistant/mentionables")
      .then((data) => setMentionables(parseMentionables(data)))
      .catch(() => {
        // best-effort: @mention autocomplete just won't have suggestions
      });
  }, [open]);

  // y is only meaningful client-side (needs window height), so it starts
  // null (tab falls back to a CSS bottom-anchored position) and gets a real
  // pixel value — restored from last drag, or a sensible default — once
  // mounted in the browser.
  useEffect(() => {
    const raw = localStorage.getItem(POSITION_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (!Number.isNaN(parsed)) {
        setY(parsed);
        return;
      }
    }
    setY(window.innerHeight - TAB_SIZE - 96);
  }, []);

  /** Only the conversation in this browser is cleared; there is no server-side session. */
  function clearConversation() {
    if (sending) return;
    setMessages([]);
    setShowProgress(false);
    setConfigMissing([]);
    toast("已清空对话");
  }

  async function handleSend(text: string, mentionedIds: string[] = []) {
    const request = assistantRequest(messages, text, mentionedIds, mentionables);
    const controller = new AbortController();
    abortRef.current = controller;
    setConfigMissing([]);
    setConnectionLost(false);
    setRunKey((k) => k + 1);
    setShowProgress(true);
    setSending(true);
    setMessages((m) => [...m, { role: "user", content: text }]);
    // The same pure reducer as the panel, folded locally so the final result is at hand when the stream ends.
    let view: RunView<AssistantResult> = initialRunView;
    let runStarted = false;
    const onEvent = (event: WireEvent) => {
      if (event.type === "RUN_STARTED") runStarted = true;
      view = reduceAssistantRunView(view, event);
      dispatch(event);
    };
    try {
      await streamAssistant(request, onEvent, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const outcome = assistantOutcome(view.result);
      if (outcome.toast) toast(outcome.toast);
      setMessages((m) => [...m, { role: "assistant", content: outcome.message }]);
    } catch (err) {
      if (controller.signal.aborted) return;
      const outcome = generateErrorOutcome(err, runStarted);
      if ("missing" in outcome) {
        setConfigMissing(outcome.missing);
      } else {
        setConnectionLost(outcome.connectionLost);
        toast(outcome.message);
        setMessages((m) => [...m, { role: "assistant", content: `⚠️ ${outcome.message}` }]);
      }
    } finally {
      if (abortRef.current === controller) setSending(false);
    }
  }

  function onPointerDown(e: ReactPointerEvent<HTMLButtonElement>) {
    const currentY = y ?? e.clientY - TAB_SIZE / 2;
    dragRef.current = { dragging: true, startY: e.clientY, origY: currentY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragRef.current.dragging) return;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dy) > DRAG_THRESHOLD) dragRef.current.moved = true;
    setY(clamp(dragRef.current.origY + dy, 0, window.innerHeight - TAB_SIZE));
  }

  function onPointerUp() {
    if (!dragRef.current.dragging) return;
    dragRef.current.dragging = false;
    setY((current) => {
      if (current !== null) localStorage.setItem(POSITION_KEY, String(current));
      return current;
    });
  }

  function handleClick() {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    setOpen((o) => !o);
  }

  function panelStyle(): CSSProperties {
    if (y === null) return {};
    const vh = window.innerHeight;
    const spaceAbove = y - GAP;
    const top =
      spaceAbove >= PANEL_HEIGHT ? y - PANEL_HEIGHT - GAP : clamp(y + TAB_SIZE + GAP, GAP, vh - PANEL_HEIGHT - GAP);
    return { top, bottom: "auto" };
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        style={y === null ? undefined : { top: y, bottom: "auto" }}
        className={`fixed z-40 flex h-14 w-14 touch-none cursor-grab items-center justify-center rounded-full bg-neutral-900 text-sm font-medium text-white shadow-lg transition-[right] duration-200 ease-out select-none active:cursor-grabbing dark:bg-white dark:text-neutral-900 ${
          open ? "right-0" : "-right-7 hover:right-0"
        }`}
        aria-label="打开助手（沿右边缘可拖动）"
      >
        {open ? "Close" : "AI"}
      </button>
      {open && (
        <div
          style={panelStyle()}
          className="fixed right-16 z-40 flex h-[32rem] w-96 flex-col overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-xl dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
            <span className="text-sm font-medium">助手 · 管理 skills</span>
            <button
              type="button"
              onClick={clearConversation}
              disabled={sending}
              className="rounded px-2 py-1 text-xs text-neutral-500 hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
              title="清空这里的对话记录（不影响已修改的 skill）"
            >
              清空对话
            </button>
          </div>
          {configMissing.length > 0 && (
            <p className="px-3 pt-2 text-sm text-amber-700 dark:text-amber-300">
              模型配置不完整(缺少:{missingLabels(configMissing)})。
              <Link href="/settings" className="underline">
                去设置
              </Link>
            </p>
          )}
          {configMissing.length === 0 && showProgress && (
            <div className="max-h-[40%] shrink-0 overflow-y-auto px-3 pt-2">
              <RunProgress key={runKey} view={runView} connectionLost={connectionLost} />
            </div>
          )}
          <ChatPanel
            className="min-h-0 flex-1"
            messages={messages}
            onSend={handleSend}
            sending={sending}
            placeholder="让我查看或修改 skills/ 下的 skill…"
            mentionables={mentionables}
          />
        </div>
      )}
    </>
  );
}
