"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChatPanel, type ChatMessage, type MentionItem } from "@/components/ChatPanel";
import { InlineActivity } from "@/components/InlineActivity";
import { toast } from "@/lib/toast";
import { ApiError, apiGet, apiPost, apiPut, apiDelete } from "@/lib/apiClient";
import type { DistillResult, HighlightResult } from "@/lib/distillResult";
import {
  applyDistillOutcome, CHAT_ACTIVITY, chatRequest, distillOutcome, EXTRACT_ACTIVITY, extractMessage, extractRequest,
  isExtractMessage, reduceDistillRunView, replyIndex, streamDistill, withChatMessage, type DistillRequest,
} from "@/lib/experienceDistill";
import type { WireEvent } from "@/lib/generationEvents";
import { generateErrorOutcome } from "@/lib/generatePageView";
import type { ActivityPhrases, ChatActivity } from "@/lib/inlineActivity";
import { initialRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";
import { useReportDirty, UNSAVED_CHANGES_MESSAGE } from "@/lib/unsavedChanges";

type ExperienceType = "intern" | "project";

type ExperienceSummary = {
  id: string;
  title: string;
  org: string;
  type: ExperienceType;
  updatedAt: string;
};

type Highlight = HighlightResult & { id?: string };

type Experience = ExperienceSummary & {
  startDate: string;
  endDate: string;
  location: string;
  rawInput: string;
  chatHistory: ChatMessage[];
  highlights: Highlight[];
};

const EMPTY_HIGHLIGHT: Highlight = {
  title: "",
  situation: "",
  task: "",
  action: "",
  result: "",
  quantify: "",
  resumeBullet: "",
  tags: [],
  skills: [],
};

const EMPTY: Experience = {
  id: "",
  title: "",
  org: "",
  type: "intern",
  startDate: "",
  endDate: "",
  location: "",
  rawInput: "",
  chatHistory: [],
  highlights: [],
  updatedAt: "",
};

export default function ExperiencePage() {
  const [list, setList] = useState<ExperienceSummary[]>([]);
  const [current, setCurrent] = useState<Experience>(EMPTY);
  const [savedSnapshot, setSavedSnapshot] = useState<Experience>(EMPTY);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  // The running turn's view and wording, shown as the live activity line at the end of the chat.
  const [liveView, setLiveView] = useState<RunView<DistillResult>>(initialRunView);
  const [livePhrases, setLivePhrases] = useState<ActivityPhrases>(CHAT_ACTIVITY);
  // Each finished run, by the chat index of the assistant message it produced. Local only: chatHistory is
  // saved and sent as plain role/content, so the activity lives beside it, not in it.
  const [activities, setActivities] = useState<Record<number, ChatActivity<DistillResult>>>({});
  const [configMissing, setConfigMissing] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const isDirty = JSON.stringify(current) !== JSON.stringify(savedSnapshot);
  useReportDirty(isDirty);

  function confirmDiscardIfDirty() {
    return !isDirty || confirm(UNSAVED_CHANGES_MESSAGE);
  }

  async function refreshList() {
    setList(await apiGet<ExperienceSummary[]>("/api/experiences"));
  }

  useEffect(() => {
    refreshList();
  }, []);

  // Leaving the page stops reading the stream; the server finishes the run and drops the result.
  useEffect(() => () => abortRef.current?.abort(), []);

  /** A turn's result belongs to the experience it was started for: switching away drops it. */
  function stopReading() {
    abortRef.current?.abort();
    setActivities({});
    setConfigMissing([]);
  }

  function startNew() {
    if (!confirmDiscardIfDirty()) return;
    stopReading();
    setCurrent(EMPTY);
    setSavedSnapshot(EMPTY);
  }

  async function loadExperience(id: string) {
    if (!confirmDiscardIfDirty()) return;
    stopReading();
    const data = await apiGet<Experience>(`/api/experiences/${id}`);
    setCurrent(data);
    setSavedSnapshot(data);
  }

  /** Streams one turn; `userMessage` is what the conversation shows for it. */
  async function runTurn(request: DistillRequest, userMessage: string, phrases: ActivityPhrases) {
    const controller = new AbortController();
    abortRef.current = controller;
    const at = replyIndex(current);
    const keep = (activity: ChatActivity<DistillResult>) => setActivities((a) => ({ ...a, [at]: activity }));
    setConfigMissing([]);
    setLiveView(initialRunView);
    setLivePhrases(phrases);
    setSending(true);
    setCurrent((c) => withChatMessage(c, "user", userMessage));
    // Folded locally so the final view is at hand when the stream ends; the live line gets every step.
    let view: RunView<DistillResult> = initialRunView;
    let runStarted = false;
    const onEvent = (event: WireEvent) => {
      if (event.type === "RUN_STARTED") runStarted = true;
      view = reduceDistillRunView(view, event);
      setLiveView(view);
    };
    try {
      await streamDistill(request, onEvent, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const outcome = distillOutcome(view.result);
      if (outcome.toast) toast(outcome.toast);
      keep({ view, connectionLost: false });
      setCurrent((c) => applyDistillOutcome(c, outcome));
    } catch (err) {
      if (controller.signal.aborted) return;
      const outcome = generateErrorOutcome(err, runStarted);
      if ("missing" in outcome) {
        setConfigMissing(outcome.missing);
      } else {
        if (view.phase !== "idle") keep({ view, connectionLost: outcome.connectionLost });
        toast(outcome.message);
        setCurrent((c) => withChatMessage(c, "assistant", `⚠️ ${outcome.message}`));
      }
    } finally {
      if (abortRef.current === controller) setSending(false);
    }
  }

  async function extract() {
    if (!current.rawInput.trim()) return;
    await runTurn(extractRequest(current), extractMessage(current), EXTRACT_ACTIVITY);
  }

  async function sendChat(text: string, mentionedIds: string[] = []) {
    await runTurn(chatRequest(current, text, mentionedIds), text, CHAT_ACTIVITY);
  }

  function clearChatHistory() {
    if (sending) return;
    if (current.chatHistory.length === 0) return;
    if (!confirm("清空对话历史？已提取的 highlights 不会被删除，但对话上下文会丢失。")) return;
    setCurrent((c) => ({ ...c, chatHistory: [] }));
    setActivities({});
    toast("已清空对话");
  }

  function updateHighlight(index: number, patch: Partial<Highlight>) {
    setCurrent((c) => ({
      ...c,
      highlights: c.highlights.map((h, i) => (i === index ? { ...h, ...patch } : h)),
    }));
  }

  function addHighlight() {
    setCurrent((c) => ({ ...c, highlights: [...c.highlights, { ...EMPTY_HIGHLIGHT }] }));
  }

  function removeHighlight(index: number) {
    setCurrent((c) => ({ ...c, highlights: c.highlights.filter((_, i) => i !== index) }));
  }

  async function save() {
    setSaving(true);
    try {
      const payload = {
        title: current.title,
        org: current.org,
        type: current.type,
        startDate: current.startDate,
        endDate: current.endDate,
        location: current.location,
        rawInput: current.rawInput,
        chatHistory: current.chatHistory,
        highlights: current.highlights,
      };
      const saved = current.id
        ? await apiPut<Experience>(`/api/experiences/${current.id}`, payload)
        : await apiPost<Experience>("/api/experiences", payload);
      setCurrent(saved);
      setSavedSnapshot(saved);
      await refreshList();
      toast("已保存");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  async function deleteExperience(id: string) {
    const target = list.find((e) => e.id === id);
    if (!confirm(`删除经历「${target?.title || "未命名"}」？其下所有 highlight 也会被删除。`)) return;
    await apiDelete(`/api/experiences/${id}`);
    if (current.id === id) {
      stopReading();
      setCurrent(EMPTY);
      setSavedSnapshot(EMPTY);
    }
    await refreshList();
    toast("已删除");
  }

  return (
    <div className="flex h-full min-h-0">
      <aside className="w-56 shrink-0 overflow-y-auto border-r border-neutral-200 p-3 dark:border-neutral-800">
        <button type="button" className="btn-secondary mb-3 w-full" onClick={startNew}>
          + 新建经历
        </button>
        <div className="flex flex-col gap-1">
          {list.map((e) => (
            <div
              key={e.id}
              className={`group flex items-center rounded hover:bg-black/5 dark:hover:bg-white/10 ${
                current.id === e.id ? "bg-black/5 dark:bg-white/10" : ""
              }`}
            >
              <button
                type="button"
                onClick={() => loadExperience(e.id)}
                className="min-w-0 flex-1 px-2 py-1.5 text-left text-sm"
              >
                <div className="truncate font-medium">{e.title || "(未命名)"}</div>
                <div className="truncate text-xs text-neutral-500">{e.org}</div>
              </button>
              <button
                type="button"
                onClick={() => deleteExperience(e.id)}
                title="删除经历"
                className="mr-1 shrink-0 rounded px-1.5 py-1 text-xs text-neutral-400 opacity-0 hover:text-red-500 group-hover:opacity-100"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </aside>

      <div className="grid min-h-0 flex-1 grid-cols-2">
        <div className="flex min-h-0 flex-col">
        <div className="shrink-0 p-4 pb-0">
          <div className="mb-3 grid grid-cols-2 gap-2">
            <input
              className="input"
              placeholder="经历标题"
              value={current.title}
              onChange={(e) => setCurrent((c) => ({ ...c, title: e.target.value }))}
            />
            <input
              className="input"
              placeholder="公司/项目名"
              value={current.org}
              onChange={(e) => setCurrent((c) => ({ ...c, org: e.target.value }))}
            />
            <select
              className="input"
              value={current.type}
              onChange={(e) => setCurrent((c) => ({ ...c, type: e.target.value as ExperienceType }))}
            >
              <option value="intern">实习</option>
              <option value="project">项目</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input
                className="input"
                placeholder="起始 2025-06"
                value={current.startDate}
                onChange={(e) => setCurrent((c) => ({ ...c, startDate: e.target.value }))}
              />
              <input
                className="input"
                placeholder="结束 2025-08"
                value={current.endDate}
                onChange={(e) => setCurrent((c) => ({ ...c, endDate: e.target.value }))}
              />
            </div>
            <input
              className="input col-span-2"
              placeholder="地区，如 Pittsburgh, PA 或 Wuhan, China"
              value={current.location}
              onChange={(e) => setCurrent((c) => ({ ...c, location: e.target.value }))}
            />
          </div>
          <textarea
            className="textarea w-full"
            rows={6}
            placeholder="粘贴完整经历描述…（一段经历里可以包含多个独立的 highlight）"
            value={current.rawInput}
            onChange={(e) => setCurrent((c) => ({ ...c, rawInput: e.target.value }))}
          />
          <button type="button" className="btn-primary mt-2" onClick={extract} disabled={sending}>
            {sending ? "提取中…" : "提取 Highlights"}
          </button>

          <div className="mt-4 flex items-center justify-between">
            <h2 className="text-sm font-medium text-neutral-600 dark:text-neutral-400">
              Highlights（{current.highlights.length}）
            </h2>
            <button type="button" className="btn-secondary" onClick={addHighlight}>
              + 手动添加一条
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 pt-2">
          <div className="flex flex-col gap-3">
            {current.highlights.map((h, i) => (
              <HighlightCard
                key={h.id ?? i}
                highlight={h}
                onChange={(patch) => updateHighlight(i, patch)}
                onRemove={() => removeHighlight(i)}
              />
            ))}
            {current.highlights.length === 0 && (
              <p className="text-sm text-neutral-500">还没有 highlight，先粘贴原文提取，或手动添加一条。</p>
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-neutral-200 p-4 dark:border-neutral-800">
          <button type="button" className="btn-primary w-full" onClick={save} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
        </div>

        <div className="flex min-h-0 flex-col border-l border-neutral-200 dark:border-neutral-800">
          <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
            <span className="text-sm font-medium text-neutral-600 dark:text-neutral-400">对话</span>
            <button
              type="button"
              onClick={clearChatHistory}
              disabled={sending}
              className="rounded px-2 py-1 text-xs text-neutral-500 hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
              title="清空对话历史（不影响已提取的 highlights）"
            >
              清空历史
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
          <ChatPanel
            className="min-h-0 flex-1"
            messages={current.chatHistory}
            onSend={sendChat}
            sending={sending}
            placeholder="继续对话，调整提取结果…"
            mentionables={current.highlights.map(
              (h, i): MentionItem => ({ id: String(i), label: h.title || `Highlight ${i + 1}` })
            )}
            isHidden={isExtractMessage}
            beforeMessage={(i) => {
              const activity = activities[i];
              return activity ? (
                <InlineActivity view={activity.view} phrases={CHAT_ACTIVITY} live={false} connectionLost={activity.connectionLost} />
              ) : null;
            }}
            pending={<InlineActivity view={liveView} phrases={livePhrases} live />}
            scrollKey={liveView.lastSeq}
          />
        </div>
      </div>
    </div>
  );
}

function HighlightCard({
  highlight,
  onChange,
  onRemove,
}: {
  highlight: Highlight;
  onChange: (patch: Partial<Highlight>) => void;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [tagInput, setTagInput] = useState("");

  function addTag() {
    const t = tagInput.trim();
    if (!t) return;
    if (!highlight.tags.includes(t)) onChange({ tags: [...highlight.tags, t] });
    setTagInput("");
  }

  function removeTag(tag: string) {
    onChange({ tags: highlight.tags.filter((t) => t !== tag) });
  }

  return (
    <div className="card">
      <div className="mb-2 flex items-start gap-2">
        <input
          className="input flex-1 font-medium"
          placeholder="Highlight 标题"
          value={highlight.title}
          onChange={(e) => onChange({ title: e.target.value })}
        />
        <button
          type="button"
          className="btn-secondary shrink-0"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "收起" : "展开 STAR-Q"}
        </button>
        <button type="button" className="shrink-0 text-xs text-red-600 hover:underline" onClick={onRemove}>
          删除
        </button>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-neutral-600 dark:text-neutral-400">Resume Bullet</span>
        <textarea
          className="textarea"
          rows={2}
          value={highlight.resumeBullet}
          onChange={(e) => onChange({ resumeBullet: e.target.value })}
        />
      </label>

      {expanded && (
        <div className="mt-2 flex flex-col gap-2">
          <StarQField label="Situation" value={highlight.situation} onChange={(v) => onChange({ situation: v })} />
          <StarQField label="Task" value={highlight.task} onChange={(v) => onChange({ task: v })} />
          <StarQField label="Action" value={highlight.action} onChange={(v) => onChange({ action: v })} />
          <StarQField label="Result" value={highlight.result} onChange={(v) => onChange({ result: v })} />
          <StarQField label="Quantify" value={highlight.quantify} onChange={(v) => onChange({ quantify: v })} />
        </div>
      )}

      <div className="mt-2">
        <div className="mb-1 flex flex-wrap gap-1.5">
          {highlight.tags.map((tag) => (
            <span key={tag} className="tag">
              {tag}
              <button type="button" className="ml-1.5 text-neutral-400 hover:text-red-500" onClick={() => removeTag(tag)}>
                ×
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <input
            className="input flex-1"
            placeholder="添加标签…"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
          />
          <button type="button" className="btn-secondary" onClick={addTag}>
            添加
          </button>
        </div>
      </div>
    </div>
  );
}

function StarQField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-neutral-600 dark:text-neutral-400">{label}</span>
      <textarea className="textarea" rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
