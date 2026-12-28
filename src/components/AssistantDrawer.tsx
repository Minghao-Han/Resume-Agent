"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot } from "lucide-react";
import { toast } from "sonner";
import { ChatPanel, type ChatMessage, type MentionItem } from "./ChatPanel";
import { InlineActivity } from "./InlineActivity";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { apiGet } from "@/lib/apiClient";
import {
  ASSISTANT_ACTIVITY, assistantOutcome, assistantRequest, parseMentionables, readStoredMessages, reduceAssistantRunView,
  storedState, streamAssistant,
} from "@/lib/assistantChat";
import type { AssistantResult } from "@/lib/assistantResult";
import type { WireEvent } from "@/lib/generationEvents";
import { generateErrorOutcome } from "@/lib/generatePageView";
import type { ChatActivity } from "@/lib/inlineActivity";
import { initialRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";

const STORAGE_KEY = "resume-agent:assistant-drawer";
// Questions only: a starter runs on one click, so none of them changes a skill.
const STARTERS = ["现在有哪些 skill？", "简历里每段经历最多写几条？"];

/** A chat message plus, for an assistant reply, the run that produced it (local only: never saved or sent). */
type DrawerMessage = ChatMessage & { activity?: ChatActivity<AssistantResult> };

export function AssistantDrawer() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<DrawerMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sending, setSending] = useState(false);
  const [mentionables, setMentionables] = useState<MentionItem[]>([]);
  // The running turn's view, shown as the live activity line at the end of the conversation.
  const [liveView, setLiveView] = useState<RunView<AssistantResult>>(initialRunView);
  const [configMissing, setConfigMissing] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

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

  /** Only the conversation in this browser is cleared; there is no server-side session. */
  function clearConversation() {
    if (sending || messages.length === 0) return;
    const previous = messages;
    setMessages([]);
    setConfigMissing([]);
    toast("已清空对话", {
      description: "已经改过的 skill 不受影响。",
      // Only while the conversation is still empty: a turn started since then must not be overwritten.
      action: { label: "撤销", onClick: () => setMessages((m) => (m.length === 0 ? previous : m)) },
    });
  }

  async function handleSend(text: string, mentionedIds: string[] = []) {
    const request = assistantRequest(messages, text, mentionedIds, mentionables);
    const controller = new AbortController();
    abortRef.current = controller;
    setConfigMissing([]);
    setLiveView(initialRunView);
    setSending(true);
    setMessages((m) => [...m, { role: "user", content: text }]);
    // Folded locally so the final view is at hand when the stream ends; the live line gets every step.
    let view: RunView<AssistantResult> = initialRunView;
    let runStarted = false;
    const onEvent = (event: WireEvent) => {
      if (event.type === "RUN_STARTED") runStarted = true;
      view = reduceAssistantRunView(view, event);
      setLiveView(view);
    };
    try {
      await streamAssistant(request, onEvent, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const outcome = assistantOutcome(view.result);
      if (outcome.toast) toast.error(outcome.toast);
      const activity = { view, connectionLost: false };
      setMessages((m) => [...m, { role: "assistant", content: outcome.message, activity }]);
    } catch (err) {
      if (controller.signal.aborted) return;
      const outcome = generateErrorOutcome(err, runStarted);
      if ("missing" in outcome) {
        setConfigMissing(outcome.missing);
      } else {
        toast.error(outcome.message);
        const activity = view.phase === "idle" ? undefined : { view, connectionLost: outcome.connectionLost };
        setMessages((m) => [...m, { role: "assistant", content: `⚠️ ${outcome.message}`, activity }]);
      }
    } finally {
      if (abortRef.current === controller) setSending(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button size="sm" variant="outline">
          <Bot /> 助手
        </Button>
      </SheetTrigger>
      <SheetContent
        className="flex w-full flex-col gap-0 sm:max-w-md"
        onEscapeKeyDown={(event) => {
          // Escape with the @ list open closes that list (ChatPanel handles it), not the whole sheet.
          if (event.target instanceof HTMLElement && event.target.dataset.mentionOpen !== undefined) event.preventDefault();
        }}
      >
        <SheetHeader className="border-b">
          <SheetTitle className="font-display">助手</SheetTitle>
          <SheetDescription>查看和修改应用的 skill：生成简历、提炼经历时遵循的规则。</SheetDescription>
        </SheetHeader>
        {configMissing.length > 0 && (
          <p role="status" className="mx-4 mt-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
            还没配好模型（缺少：{missingLabels(configMissing)}），这一轮没有运行。
            <Link href="/settings" className="font-medium underline underline-offset-4" onClick={() => setOpen(false)}>
              去设置
            </Link>
          </p>
        )}
        <ChatPanel
          className="min-h-0 flex-1"
          messages={messages}
          onSend={handleSend}
          sending={sending}
          placeholder="想了解或修改哪条规则？"
          mentionables={mentionables}
          emptyHint={
            <div className="space-y-3 pt-6">
              <p className="text-center text-sm text-muted-foreground">
                可以问它规则是什么，也可以让它改；输入 @ 可以点名某个 skill。改动会列出涉及的文件。
              </p>
              <div className="flex flex-col items-center gap-2">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    disabled={sending}
                    onClick={() => handleSend(starter)}
                    className="rounded-full border bg-card px-3 py-1.5 text-sm transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          }
          beforeMessage={(i) => {
            const activity = messages[i]?.activity;
            return activity ? (
              <InlineActivity view={activity.view} phrases={ASSISTANT_ACTIVITY} live={false} connectionLost={activity.connectionLost} />
            ) : null;
          }}
          pending={<InlineActivity view={liveView} phrases={ASSISTANT_ACTIVITY} live />}
          scrollKey={liveView.lastSeq}
        />
        {messages.length > 0 && (
          <div className="shrink-0 px-4 pb-3">
            <button
              type="button"
              onClick={clearConversation}
              disabled={sending}
              className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              清空对话（不影响已经改过的 skill）
            </button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
