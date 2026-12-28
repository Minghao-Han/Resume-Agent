"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "cn";
import { AtSign, ChevronDown, Plus, Sparkles, Trash2, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { ChatPanel, type ChatMessage, type ChatPanelHandle, type MentionItem } from "@/components/ChatPanel";
import { UNSAVED_CONFIRM, useConfirm } from "@/components/ConfirmDialog";
import { InlineActivity } from "@/components/InlineActivity";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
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
import { useReportDirty } from "@/lib/unsavedChanges";

type ExperienceType = "intern" | "project";

type ExperienceSummary = {
  id: string;
  title: string;
  org: string;
  type: ExperienceType;
  updatedAt: string;
  /** The list endpoint sends the highlights too; the list only counts them. */
  highlights?: unknown[];
};

type Highlight = HighlightResult & { id?: string };

type Experience = Omit<ExperienceSummary, "highlights"> & {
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

const TYPE_LABELS: Record<ExperienceType, string> = { intern: "实习", project: "项目" };

type StarQKey = "situation" | "task" | "action" | "result" | "quantify";
const STARQ: { key: StarQKey; label: string; hint: string }[] = [
  { key: "situation", label: "情境", hint: "Situation" },
  { key: "task", label: "任务", hint: "Task" },
  { key: "action", label: "行动", hint: "Action" },
  { key: "result", label: "结果", hint: "Result" },
  { key: "quantify", label: "数字", hint: "Quantify" },
];

function reasonOf(err: unknown): string {
  // ApiError messages are already sentences; strip the full stop so they fit inside ours.
  return err instanceof ApiError ? err.message.replace(/[。.]$/, "") : "网络或服务器出了问题";
}

function nameOf(experience: { org: string; title: string }): string {
  return [experience.org, experience.title].filter(Boolean).join(" · ") || "未命名经历";
}

export default function ExperiencePage() {
  // null while the list has not arrived yet.
  const [list, setList] = useState<ExperienceSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [current, setCurrent] = useState<Experience>(EMPTY);
  const [savedSnapshot, setSavedSnapshot] = useState<Experience>(EMPTY);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [openCard, setOpenCard] = useState<number | null>(null);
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
  const chatRef = useRef<ChatPanelHandle>(null);
  // Counts every replacement of the experience being edited (new, open another, delete), so that
  // something started for one experience (a toast's "撤销", a confirmation) never lands on the next.
  const draftRef = useRef(0);
  // Counts loads, so that only the latest one opened is shown.
  const loadRef = useRef(0);
  const confirm = useConfirm();

  const isDirty = JSON.stringify(current) !== JSON.stringify(savedSnapshot);
  useReportDirty(isDirty);

  async function confirmDiscardIfDirty() {
    return !isDirty || (await confirm(UNSAVED_CONFIRM));
  }

  async function refreshList() {
    try {
      setList(await apiGet<ExperienceSummary[]>("/api/experiences"));
      setListError(null);
    } catch (err) {
      setListError(reasonOf(err));
    }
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

  function replaceDraft(next: Experience) {
    draftRef.current += 1;
    stopReading();
    setCurrent(next);
    setSavedSnapshot(next);
    setOpenCard(null);
  }

  async function startNew() {
    if (!(await confirmDiscardIfDirty())) return;
    loadRef.current += 1;
    setLoadingId(null);
    replaceDraft(EMPTY);
  }

  async function loadExperience(id: string) {
    if (id === current.id && loadingId === null) return;
    if (!(await confirmDiscardIfDirty())) return;
    // The run in flight belongs to the experience being left, whether or not the next one loads.
    stopReading();
    const load = ++loadRef.current;
    setLoadingId(id);
    try {
      const data = await apiGet<Experience>(`/api/experiences/${id}`);
      if (loadRef.current === load) replaceDraft(data);
    } catch (err) {
      // On failure the experience that was open stays open.
      if (loadRef.current === load) toast.error(`没读出这段经历：${reasonOf(err)}。可以再点一次试试。`);
    } finally {
      if (loadRef.current === load) setLoadingId(null);
    }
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
      if (outcome.toast) toast.error(outcome.toast);
      keep({ view, connectionLost: false });
      setCurrent((c) => applyDistillOutcome(c, outcome));
    } catch (err) {
      if (controller.signal.aborted) return;
      const outcome = generateErrorOutcome(err, runStarted);
      if ("missing" in outcome) {
        setConfigMissing(outcome.missing);
      } else {
        if (view.phase !== "idle") keep({ view, connectionLost: outcome.connectionLost });
        toast.error(outcome.message);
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

  async function clearChatHistory() {
    if (sending) return;
    if (current.chatHistory.length === 0) return;
    const token = draftRef.current;
    const confirmed = await confirm({
      title: "清空这段对话？",
      description: "已经提炼出的亮点不会删除，但模型会忘掉之前聊过的内容。",
      confirmLabel: "清空对话",
      cancelLabel: "保留",
    });
    if (!confirmed || draftRef.current !== token) return;
    setCurrent((c) => ({ ...c, chatHistory: [] }));
    setActivities({});
  }

  function update(patch: Partial<Experience>) {
    setCurrent((c) => ({ ...c, ...patch }));
  }

  function updateHighlight(index: number, patch: Partial<Highlight>) {
    setCurrent((c) => ({
      ...c,
      highlights: c.highlights.map((h, i) => (i === index ? { ...h, ...patch } : h)),
    }));
  }

  function addHighlight() {
    setOpenCard(current.highlights.length);
    setCurrent((c) => ({ ...c, highlights: [...c.highlights, { ...EMPTY_HIGHLIGHT }] }));
  }

  function removeHighlight(index: number) {
    const removed = current.highlights[index];
    const token = draftRef.current;
    setCurrent((c) => ({ ...c, highlights: c.highlights.filter((_, i) => i !== index) }));
    setOpenCard(null);
    toast(`已删除亮点「${removed.title || "未命名"}」`, {
      description: "保存之后才会真正删除。",
      action: {
        label: "撤销",
        onClick: () => {
          // Another experience is open by now: putting the highlight back would add it to the wrong one.
          if (draftRef.current !== token) return;
          setCurrent((c) => {
            const highlights = [...c.highlights];
            highlights.splice(Math.min(index, highlights.length), 0, removed);
            return { ...c, highlights };
          });
        },
      },
    });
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
      toast.success(`已保存「${nameOf(saved)}」`, {
        description: saved.highlights.length > 0
          ? `${saved.highlights.length} 条亮点，生成简历时可以选用。`
          : "还没有亮点：贴上原文点「提炼亮点」，或手动添加。",
      });
      await refreshList();
    } catch (err) {
      toast.error(`没保存上：${reasonOf(err)}。你的修改还在，可以再试一次。`);
    } finally {
      setSaving(false);
    }
  }

  async function deleteCurrent() {
    const target = current;
    if (!target.id) return;
    const confirmed = await confirm({
      title: `删除「${nameOf(target)}」？`,
      description: `这段经历和它的 ${target.highlights.length} 条亮点都会删除，不能恢复。已经生成的简历不受影响。`,
      confirmLabel: "删除经历",
      cancelLabel: "保留",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await apiDelete(`/api/experiences/${target.id}`);
    } catch (err) {
      toast.error(`没删掉：${reasonOf(err)}。这段经历还在，可以再试一次。`);
      return;
    }
    loadRef.current += 1;
    setLoadingId(null);
    replaceDraft(EMPTY);
    toast.success(`已删除「${nameOf(target)}」`);
    await refreshList();
  }

  const missingNumbers = current.highlights.filter((h) => h.quantify.trim() === "").length;
  const hasHighlights = current.highlights.length > 0;

  return (
    <div className="grid h-full min-h-0 grid-cols-[15rem_minmax(0,1fr)_minmax(20rem,26rem)]">
      <aside className="flex min-h-0 flex-col border-r">
        <div className="flex items-center justify-between p-4">
          <h1 className="font-display text-lg font-semibold">经历库</h1>
          <Button size="sm" variant="outline" onClick={startNew}>
            <Plus /> 新建
          </Button>
        </div>
        {listError !== null && (
          <div className="mx-2 mb-2 rounded-md border border-destructive/40 p-3 text-sm">
            <p className="text-destructive">经历列表没读出来：{listError}。</p>
            <Button size="sm" variant="outline" className="mt-2" onClick={refreshList}>
              再试一次
            </Button>
          </div>
        )}
        {list === null && listError === null && (
          <div className="space-y-2 px-2" aria-hidden>
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        )}
        {list !== null && list.length === 0 && listError === null && (
          <p className="px-4 text-sm text-muted-foreground">还没有经历。填好右边的表单并保存，它就会出现在这里。</p>
        )}
        {list !== null && list.length > 0 && (
          <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-4">
            {list.map((item) => {
              const selected = item.id === (loadingId ?? current.id);
              const count = item.highlights?.length ?? 0;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => loadExperience(item.id)}
                    aria-current={selected}
                    className={cn(
                      "w-full rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent",
                      selected && "bg-accent",
                    )}
                  >
                    {/* Projects often have no organization: the title then takes the first line. */}
                    <div className="truncate font-medium">{item.org || item.title || "未命名经历"}</div>
                    {item.org && <div className="truncate text-xs text-muted-foreground">{item.title || "还没填标题"}</div>}
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant="outline" className="px-1.5 py-0 text-[10px]">{TYPE_LABELS[item.type]}</Badge>
                      {count > 0 ? `${count} 条亮点` : "未提炼"}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <section className="flex min-h-0 flex-col">
        {loadingId !== null ? (
          <div className="min-h-0 flex-1 space-y-6 p-6" aria-busy="true" aria-label="正在读取这段经历">
            <div className="grid grid-cols-2 gap-3">
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
            </div>
            <Skeleton className="h-36" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-6">
            <div className="grid grid-cols-6 gap-3">
              <div className="col-span-3 space-y-1.5">
                <Label htmlFor="exp-org">公司 / 项目</Label>
                <Input id="exp-org" value={current.org} onChange={(e) => update({ org: e.target.value })} placeholder="如：云帆数据" />
              </div>
              <div className="col-span-3 space-y-1.5">
                <Label htmlFor="exp-title">职位 / 角色</Label>
                <Input id="exp-title" value={current.title} onChange={(e) => update({ title: e.target.value })} placeholder="如：前端工程师" />
              </div>
              <div className="col-span-1 space-y-1.5">
                <Label htmlFor="exp-type">类型</Label>
                <Select value={current.type} onValueChange={(value) => update({ type: value as ExperienceType })}>
                  <SelectTrigger id="exp-type" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="intern">{TYPE_LABELS.intern}</SelectItem>
                    <SelectItem value="project">{TYPE_LABELS.project}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-1 space-y-1.5">
                <Label htmlFor="exp-start">开始</Label>
                <Input id="exp-start" value={current.startDate} onChange={(e) => update({ startDate: e.target.value })} placeholder="2025-06" />
              </div>
              <div className="col-span-1 space-y-1.5">
                <Label htmlFor="exp-end">结束</Label>
                <Input id="exp-end" value={current.endDate} onChange={(e) => update({ endDate: e.target.value })} placeholder="2025-08" />
              </div>
              <div className="col-span-3 space-y-1.5">
                <Label htmlFor="exp-location">地点</Label>
                <Input id="exp-location" value={current.location} onChange={(e) => update({ location: e.target.value })} placeholder="如：Pittsburgh, PA 或 Wuhan, China" />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="exp-raw">经历原文</Label>
              <Textarea
                id="exp-raw"
                value={current.rawInput}
                onChange={(e) => update({ rawInput: e.target.value })}
                placeholder="想到什么写什么：做了什么、为什么做、结果怎样、有没有数字。一段里可以有好几件事。"
                className="h-36 resize-none"
              />
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  不用整理格式。你已经写好的简历句子会原样保留。{hasHighlights && "重新提炼会替换下面现有的亮点。"}
                </p>
                <Button
                  onClick={extract}
                  disabled={sending || current.rawInput.trim() === ""}
                  variant={hasHighlights ? "outline" : "default"}
                >
                  <Sparkles /> {sending ? "提炼中…" : hasHighlights ? "重新提炼" : "提炼亮点"}
                </Button>
              </div>
            </div>

            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-lg font-semibold">亮点</h2>
                <span className="text-sm text-muted-foreground">{current.highlights.length} 条</span>
                {missingNumbers > 0 && (
                  <Badge variant="outline" className="border-warning/50 text-warning">
                    <TriangleAlert /> {missingNumbers} 条缺数字
                  </Badge>
                )}
                <Button size="sm" variant="ghost" className="ml-auto" onClick={addHighlight}>
                  <Plus /> 手动添加
                </Button>
              </div>

              {hasHighlights ? (
                <div className="mt-3 space-y-3">
                  {current.highlights.map((h, i) => (
                    <HighlightCard
                      key={h.id ?? i}
                      index={i}
                      highlight={h}
                      open={openCard === i}
                      onToggle={() => setOpenCard(openCard === i ? null : i)}
                      onChange={(patch) => updateHighlight(i, patch)}
                      onRemove={() => removeHighlight(i)}
                      onMention={() => chatRef.current?.mention(mentionItem(h, i))}
                    />
                  ))}
                </div>
              ) : (
                <div className="mt-3 rounded-lg border border-dashed p-8 text-center">
                  <div className="font-medium">还没有亮点</div>
                  <p className="mt-1 text-sm text-muted-foreground">在上面贴好原文，点「提炼亮点」；也可以自己手动添加。</p>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-3 border-t bg-card/60 px-6 py-3">
          {current.id && (
            <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={deleteCurrent} disabled={saving || loadingId !== null}>
              <Trash2 /> 删除这段经历
            </Button>
          )}
          <span className="ml-auto text-sm text-muted-foreground" aria-live="polite">
            {isDirty ? "有未保存的修改" : current.id ? "所有修改已保存" : "新经历，还没有内容"}
          </span>
          <Button onClick={save} disabled={saving || !isDirty || loadingId !== null}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </div>
      </section>

      <aside className="flex min-h-0 flex-col border-l bg-muted/40">
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
          <span className="font-medium">和模型一起改</span>
          {current.chatHistory.length > 0 && (
            <button
              type="button"
              onClick={clearChatHistory}
              disabled={sending}
              className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              清空对话
            </button>
          )}
        </div>
        {configMissing.length > 0 && (
          <p role="status" className="mx-4 mt-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
            还没配好模型（缺少：{missingLabels(configMissing)}），这一轮没有运行。
            <Link href="/settings" className="font-medium underline underline-offset-4">
              去设置
            </Link>
          </p>
        )}
        <ChatPanel
          ref={chatRef}
          className="min-h-0 flex-1"
          messages={current.chatHistory}
          onSend={sendChat}
          sending={sending}
          placeholder="继续对话，调整提炼结果…"
          emptyHint={
            <p className="mt-10 px-4 text-center text-sm text-muted-foreground">
              提炼之后，模型会在这里问你缺的数字和需要确认的地方。你也可以直接让它改某一条亮点。
            </p>
          }
          mentionables={current.highlights.map(mentionItem)}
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
      </aside>
    </div>
  );
}

/** How a highlight is named in the chat's @ list; its id is its position in the list. */
function mentionItem(highlight: Highlight, index: number): MentionItem {
  return { id: String(index), label: highlight.title || `亮点 ${index + 1}` };
}

function HighlightCard({
  index,
  highlight,
  open,
  onToggle,
  onChange,
  onRemove,
  onMention,
}: {
  index: number;
  highlight: Highlight;
  open: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<Highlight>) => void;
  onRemove: () => void;
  onMention: () => void;
}) {
  const [tagInput, setTagInput] = useState("");
  const noNumber = highlight.quantify.trim() === "";
  const bodyId = `highlight-${index}-body`;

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
    <div className="rounded-lg border bg-card">
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={bodyId} className="block w-full min-w-0 rounded-lg p-4 text-left">
        <div className="flex items-center gap-2">
          <span className="min-w-0 truncate font-medium">{highlight.title || "未命名亮点"}</span>
          {noNumber && <Badge variant="outline" className="border-warning/50 text-warning">缺数字</Badge>}
          <ChevronDown
            aria-hidden
            className={cn("ml-auto size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")}
          />
        </div>
        {!open && <p className="mt-1 truncate text-sm text-muted-foreground">{highlight.resumeBullet || "还没有简历要点"}</p>}
      </button>
      {open && (
        <div id={bodyId} className="space-y-4 border-t p-4">
          <div className="space-y-1.5">
            <Label htmlFor={`highlight-${index}-title`}>标题</Label>
            <Input id={`highlight-${index}-title`} value={highlight.title} onChange={(e) => onChange({ title: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`highlight-${index}-bullet`}>
              简历要点 <span className="font-normal text-muted-foreground">· 会直接写进简历的那句话</span>
            </Label>
            <Textarea
              id={`highlight-${index}-bullet`}
              value={highlight.resumeBullet}
              onChange={(e) => onChange({ resumeBullet: e.target.value })}
              className="min-h-16 resize-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            {STARQ.map((field) => {
              // An empty number is worth a nudge, not an error: amber, and never aria-invalid.
              const empty = field.key === "quantify" && noNumber;
              const id = `highlight-${index}-${field.key}`;
              return (
                <div key={field.key} className={cn("space-y-1.5", field.key === "quantify" && "col-span-2")}>
                  <Label htmlFor={id}>
                    {field.label} <span className="font-normal text-muted-foreground">{field.hint}</span>
                  </Label>
                  <Textarea
                    id={id}
                    value={highlight[field.key]}
                    onChange={(e) => onChange({ [field.key]: e.target.value })}
                    aria-describedby={empty ? `${id}-hint` : undefined}
                    className={cn(
                      "min-h-14 resize-none text-sm",
                      empty && "border-warning/60 focus-visible:border-warning focus-visible:ring-warning/30",
                    )}
                  />
                  {empty && (
                    <p id={`${id}-hint`} className="text-xs text-warning">
                      这里还没有数字。有的话补上，简历会更有说服力；没有就空着，模型不会替你编。
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="space-y-2">
            <Label htmlFor={`highlight-${index}-tag`}>标签</Label>
            <div className="flex flex-wrap items-center gap-2">
              {highlight.tags.map((tag) => (
                <Badge key={tag} variant="secondary" className="gap-1">
                  {tag}
                  <button type="button" aria-label={`移除标签 ${tag}`} onClick={() => removeTag(tag)}>
                    <X className="size-3" />
                  </button>
                </Badge>
              ))}
              <Input
                id={`highlight-${index}-tag`}
                className="h-7 w-36 text-sm"
                placeholder="输入后按回车添加"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onBlur={addTag}
                onKeyDown={(e) => {
                  // Enter also confirms an input-method composition; that one must not add a tag.
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addTag();
                  }
                }}
              />
            </div>
          </div>
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" onClick={onMention}>
              <AtSign /> 让模型改这条
            </Button>
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={onRemove}>
              <Trash2 /> 删除
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
