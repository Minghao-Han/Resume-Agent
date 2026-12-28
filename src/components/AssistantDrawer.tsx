"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot } from "lucide-react";
import { toast } from "sonner";
import { ChatPanel, type ChatMessage, type MentionItem } from "./ChatPanel";
import { InlineActivity } from "./InlineActivity";
import { useT } from "@/components/I18nProvider";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { apiGet } from "@/lib/apiClient";
import {
  ASSISTANT_ACTIVITY, assistantOutcome, assistantRequest, parseMentionables, readStoredMessages, reduceAssistantRunView,
  storedState, streamAssistant,
} from "@/lib/assistantChat";
import type { AssistantResult } from "@/lib/assistantResult";
import { errorText } from "@/lib/errors";
import type { WireEvent } from "@/lib/generationEvents";
import { generateErrorOutcome } from "@/lib/generatePageView";
import type { MessageKey } from "@/lib/i18n/translate";
import type { ChatActivity } from "@/lib/inlineActivity";
import { initialRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";

const STORAGE_KEY = "resume-agent:assistant-drawer";
// Questions only: a starter runs on one click, so none of them changes a skill.
const STARTERS: MessageKey[] = ["assistant.starters.listSkills", "assistant.starters.bulletLimit"];

/** A chat message plus, for an assistant reply, the run that produced it (local only: never saved or sent). */
type DrawerMessage = ChatMessage & { activity?: ChatActivity<AssistantResult> };

export function AssistantDrawer() {
  const t = useT();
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
    toast(t("assistant.toast.cleared"), {
      description: t("assistant.toast.clearedHint"),
      // Only while the conversation is still empty: a turn started since then must not be overwritten.
      action: { label: t("assistant.toast.undo"), onClick: () => setMessages((m) => (m.length === 0 ? previous : m)) },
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
      const outcome = assistantOutcome(view.result, t);
      if (outcome.toast) toast.error(outcome.toast);
      const activity = { view, connectionLost: false };
      setMessages((m) => [...m, { role: "assistant", content: outcome.message, activity }]);
    } catch (err) {
      if (controller.signal.aborted) return;
      const outcome = generateErrorOutcome(err, runStarted);
      if ("missing" in outcome) {
        setConfigMissing(outcome.missing);
      } else {
        const message = errorText(t, outcome.error);
        toast.error(message);
        const activity = view.phase === "idle" ? undefined : { view, connectionLost: outcome.connectionLost };
        setMessages((m) => [...m, { role: "assistant", content: `⚠️ ${message}`, activity }]);
      }
    } finally {
      if (abortRef.current === controller) setSending(false);
    }
  }

  // The notice is one sentence with a link at its end: the message marks the link's place with {settings}.
  const [beforeLink, afterLink = ""] = t("chat.modelMissing.notice", { missing: missingLabels(t, configMissing), settings: "\n" }).split("\n");

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button size="sm" variant="outline">
          <Bot /> {t("assistant.title")}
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
          <SheetTitle className="font-display">{t("assistant.title")}</SheetTitle>
          <SheetDescription>{t("assistant.description")}</SheetDescription>
        </SheetHeader>
        {configMissing.length > 0 && (
          <p role="status" className="mx-4 mt-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
            {beforeLink}
            <Link href="/settings" className="font-medium underline underline-offset-4" onClick={() => setOpen(false)}>
              {t("chat.modelMissing.settingsLink")}
            </Link>
            {afterLink}
          </p>
        )}
        <ChatPanel
          className="min-h-0 flex-1"
          messages={messages}
          onSend={handleSend}
          sending={sending}
          placeholder={t("assistant.placeholder")}
          mentionables={mentionables}
          emptyHint={
            <div className="space-y-3 pt-6">
              <p className="text-center text-sm text-muted-foreground">
                {t("assistant.emptyHint")}
              </p>
              <div className="flex flex-col items-center gap-2">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    disabled={sending}
                    onClick={() => handleSend(t(starter))}
                    className="rounded-full border bg-card px-3 py-1.5 text-sm transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    {t(starter)}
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
              {t("assistant.clear")}
            </button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
