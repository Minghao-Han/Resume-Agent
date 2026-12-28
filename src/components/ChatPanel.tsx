"use client";

import { Fragment, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref } from "react";
import { cn } from "cn";
import { SendHorizontal } from "lucide-react";
import { useT } from "@/components/I18nProvider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type MentionItem = { id: string; label: string };

/** What a page can do to the panel from outside, through `ref`. */
export type ChatPanelHandle = {
  /** Adds "@label " to the draft as if the user had picked the item from the @ list, and focuses the input. */
  mention: (item: MentionItem) => void;
};

type Props = {
  messages: ChatMessage[];
  onSend: (message: string, mentionedIds: string[]) => void | Promise<void>;
  sending?: boolean;
  placeholder?: string;
  className?: string;
  /** When provided, typing "@" opens a picker over these items (e.g. highlights to target). */
  mentionables?: MentionItem[];
  /** Messages kept in `messages` but not shown (e.g. the pasted experience on /experience). */
  isHidden?: (message: ChatMessage, index: number) => boolean;
  /** Rendered directly above message `index` (e.g. the run activity of an assistant reply). */
  beforeMessage?: (index: number) => ReactNode;
  /** Shown at the end of the list while sending, instead of the default "thinking" line. */
  pending?: ReactNode;
  /** Changes of this value also scroll the list to the bottom (e.g. a live status line updating). */
  scrollKey?: unknown;
  /** Shown while there is no message to show, instead of the placeholder text. */
  emptyHint?: ReactNode;
  ref?: Ref<ChatPanelHandle>;
};

type ActiveMention = { start: number; query: string };

function detectMention(value: string, cursor: number): ActiveMention | null {
  const upToCursor = value.slice(0, cursor);
  const atIndex = upToCursor.lastIndexOf("@");
  if (atIndex === -1) return null;
  const before = atIndex === 0 ? "" : upToCursor[atIndex - 1];
  if (before && !/\s/.test(before)) return null;
  const query = upToCursor.slice(atIndex + 1);
  if (/\s/.test(query)) return null;
  return { start: atIndex, query };
}

export function ChatPanel({
  messages, onSend, sending, placeholder, className, mentionables, isHidden, beforeMessage, pending, scrollKey, emptyHint, ref,
}: Props) {
  const t = useT();
  const [input, setInput] = useState("");
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [activeMention, setActiveMention] = useState<ActiveMention | null>(null);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingCursorRef = useRef<number | null>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, sending, scrollKey]);

  useEffect(() => {
    if (pendingCursorRef.current === null || !textareaRef.current) return;
    textareaRef.current.selectionStart = textareaRef.current.selectionEnd = pendingCursorRef.current;
    pendingCursorRef.current = null;
  }, [input]);

  useImperativeHandle(ref, () => ({
    mention(item) {
      setInput((current) => `${current}${current === "" || /\s$/.test(current) ? "" : " "}@${item.label} `);
      setMentionedIds((ids) => (ids.includes(item.id) ? ids : [...ids, item.id]));
      setActiveMention(null);
      textareaRef.current?.focus();
    },
  }), []);

  const shown = messages.map((m, i) => ({ m, i })).filter(({ m, i }) => !isHidden?.(m, i));

  const matches =
    mentionables && activeMention
      ? mentionables.filter((m) => m.label.toLowerCase().includes(activeMention.query.toLowerCase()))
      : [];
  const pickerOpen = activeMention !== null && matches.length > 0;

  function handleChange(value: string, cursor: number) {
    setInput(value);
    setActiveMention(mentionables ? detectMention(value, cursor) : null);
    setHighlightIndex(0);
  }

  function selectMention(item: MentionItem) {
    if (!activeMention || !textareaRef.current) return;
    const cursor = textareaRef.current.selectionStart;
    const before = input.slice(0, activeMention.start);
    const after = input.slice(cursor);
    const inserted = `@${item.label} `;
    setInput(before + inserted + after);
    setMentionedIds((ids) => (ids.includes(item.id) ? ids : [...ids, item.id]));
    setActiveMention(null);
    pendingCursorRef.current = (before + inserted).length;
  }

  async function handleSend() {
    const text = input.trim();
    if (!text || sending) return;
    setInput("");
    const ids = mentionedIds;
    setMentionedIds([]);
    await onSend(text, ids);
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (pickerOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlightIndex((i) => (i + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightIndex((i) => (i - 1 + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectMention(matches[highlightIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setActiveMention(null);
        return;
      }
    }
    // Enter always just inserts a newline — sending only happens via the
    // button, so a message can be drafted across multiple lines freely.
  }

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden p-4">
        {shown.length === 0 && !(sending && pending !== undefined) && (
          emptyHint ?? <p className="mt-6 px-4 text-center text-sm text-muted-foreground">{placeholder ?? t("chat.panel.empty")}</p>
        )}
        {shown.map(({ m, i }) => (
          <Fragment key={i}>
            {beforeMessage?.(i)}
            <div
              className={cn(
                "max-w-[92%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm leading-relaxed",
                m.role === "user" ? "ml-auto bg-primary text-primary-foreground" : "border bg-card",
              )}
            >
              {m.content}
            </div>
          </Fragment>
        ))}
        {sending && (pending ?? <div className="text-sm text-muted-foreground">{t("chat.panel.pending")}</div>)}
      </div>
      <div className="relative flex shrink-0 items-end gap-2 border-t p-4">
        {pickerOpen && (
          <div className="absolute bottom-full left-4 z-10 mb-1 max-h-48 w-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
            {matches.map((m, i) => (
              <button
                key={m.id}
                type="button"
                className={cn(
                  "block w-full truncate rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground",
                  i === highlightIndex && "bg-accent text-accent-foreground",
                )}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectMention(m);
                }}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
        <Textarea
          ref={textareaRef}
          // Lets a surrounding dialog tell "Escape closes the @ list" from "Escape closes me".
          data-mention-open={pickerOpen ? "" : undefined}
          className="max-h-40 min-h-16 flex-1 resize-none bg-card"
          rows={2}
          value={input}
          placeholder={
            !mentionables ? placeholder
            : placeholder ? t("chat.panel.mentionPlaceholder", { placeholder })
            : t("chat.panel.mentionOnlyPlaceholder")
          }
          aria-label={t("chat.panel.inputLabel")}
          onChange={(e) => handleChange(e.target.value, e.target.selectionStart)}
          onKeyDown={handleKeyDown}
        />
        <Button type="button" size="icon" onClick={handleSend} disabled={sending || input.trim() === ""} aria-label={t("chat.panel.send")}>
          <SendHorizontal />
        </Button>
      </div>
    </div>
  );
}
