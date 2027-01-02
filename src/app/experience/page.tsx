"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { cn } from "cn";
import { AtSign, BriefcaseBusiness, FolderOpen, ChevronDown, Plus, Sparkles, Trash2, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { ChatPanel, type ChatMessage, type ChatPanelHandle, type MentionItem } from "@/components/ChatPanel";
import { UNSAVED_CONFIRM, useConfirm } from "@/components/ConfirmDialog";
import { caughtErrorInfo, caughtErrorText, useT } from "@/components/I18nProvider";
import { InlineActivity } from "@/components/InlineActivity";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost, apiPut, apiDelete } from "@/lib/apiClient";
import type { DistillResult, HighlightResult } from "@/lib/distillResult";
import { errorText, type ErrorInfo } from "@/lib/errors";
import {
  applyDistillOutcome, CHAT_ACTIVITY, chatRequest, distillOutcome, EXTRACT_ACTIVITY, extractMessage, extractRequest,
  isExtractMessage, reduceDistillRunView, replyIndex, streamDistill, withChatMessage, type DistillRequest,
} from "@/lib/experienceDistill";
import { experienceIdentityFields, experienceName, highlightMentionLabel, STARQ_FIELDS, typeLabel, type ExperienceType } from "@/lib/experienceView";
import type { WireEvent } from "@/lib/generationEvents";
import { generateErrorOutcome } from "@/lib/generatePageView";
import type { Translate } from "@/lib/i18n/translate";
import type { ActivityPhrases, ChatActivity } from "@/lib/inlineActivity";
import { initialRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";
import { useReportDirty } from "@/lib/unsavedChanges";

type Highlight = HighlightResult & { id?: string };

type Experience = {
  id: string;
  title: string;
  org: string;
  type: ExperienceType;
  updatedAt: string;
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
  // null while the list has not arrived yet.
  const [list, setList] = useState<Experience[] | null>(null);
  const [listError, setListError] = useState<ErrorInfo | null>(null);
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
  // something started for one experience (a toast's "undo", a confirmation) never lands on the next.
  const draftRef = useRef(0);
  // Counts loads, so that only the latest one opened is shown.
  const loadRef = useRef(0);
  const listLoadRef = useRef(0);
  const confirm = useConfirm();
  const t = useT();

  const isDirty = JSON.stringify(current) !== JSON.stringify(savedSnapshot);
  useReportDirty(isDirty);

  async function confirmDiscardIfDirty() {
    return !isDirty || (await confirm(UNSAVED_CONFIRM));
  }

  /** A turn's result belongs to the experience it was started for: switching away drops it. */
  const stopReading = useCallback(() => {
    abortRef.current?.abort();
    setActivities({});
    setConfigMissing([]);
  }, []);

  const replaceDraft = useCallback((next: Experience) => {
    draftRef.current += 1;
    stopReading();
    setCurrent(next);
    setSavedSnapshot(next);
    setOpenCard(null);
  }, [stopReading]);

  const refreshList = useCallback(async (openFirst = false) => {
    const request = ++listLoadRef.current;
    const selection = loadRef.current;
    try {
      const experiences = await apiGet<Experience[]>("/api/experiences");
      if (listLoadRef.current !== request) return;
      if (openFirst && loadRef.current === selection) replaceDraft(experiences[0] ?? EMPTY);
      setList(experiences);
      setListError(null);
    } catch (err) {
      if (listLoadRef.current === request) setListError(caughtErrorInfo(err));
    }
  }, [replaceDraft]);

  useEffect(() => {
    void refreshList(true);
    return () => {
      listLoadRef.current += 1;
    };
  }, [refreshList]);

  // Leaving the page stops reading the stream; the server finishes the run and drops the result.
  useEffect(() => () => abortRef.current?.abort(), []);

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
      if (loadRef.current === load) toast.error(t("experience.toast.loadFailed", { reason: caughtErrorText(t, err) }));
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
      const outcome = distillOutcome(view.result, t);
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
        const message = errorText(t, outcome.error);
        toast.error(message);
        setCurrent((c) => withChatMessage(c, "assistant", `⚠️ ${message}`));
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
      title: t("experience.clearConfirm.title"),
      description: t("experience.clearConfirm.description"),
      confirmLabel: t("experience.clearConfirm.confirm"),
      cancelLabel: t("experience.clearConfirm.cancel"),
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
    toast(t("experience.toast.highlightRemoved", { title: removed.title || t("experience.highlight.unnamedShort") }), {
      description: t("experience.toast.highlightRemovedHint"),
      action: {
        label: t("experience.toast.undo"),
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
      toast.success(t("experience.toast.saved", { name: experienceName(saved, t) }), {
        description: saved.highlights.length > 0
          ? t("experience.toast.savedWithHighlights", { count: saved.highlights.length })
          : t("experience.toast.savedNoHighlights"),
      });
      await refreshList();
    } catch (err) {
      toast.error(t("experience.toast.saveFailed", { reason: caughtErrorText(t, err) }));
    } finally {
      setSaving(false);
    }
  }

  async function deleteCurrent() {
    const target = current;
    const selection = loadRef.current;
    if (!target.id) return;
    const confirmed = await confirm({
      title: t("experience.deleteConfirm.title", { name: experienceName(target, t) }),
      description: t("experience.deleteConfirm.description", { count: target.highlights.length }),
      confirmLabel: t("experience.deleteConfirm.confirm"),
      cancelLabel: t("experience.deleteConfirm.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await apiDelete(`/api/experiences/${target.id}`);
    } catch (err) {
      toast.error(t("experience.toast.deleteFailed", { reason: caughtErrorText(t, err) }));
      return;
    }
    const remaining = list?.filter((item) => item.id !== target.id) ?? [];
    setList(remaining);
    if (loadRef.current === selection) {
      replaceDraft(remaining[0] ?? EMPTY);
    }
    toast.success(t("experience.toast.deleted", { name: experienceName(target, t) }));
    await refreshList();
  }

  const missingNumbers = current.highlights.filter((h) => h.quantify.trim() === "").length;
  const hasHighlights = current.highlights.length > 0;
  // The notice is one sentence with a link at its end: the message marks the link's place with {settings}.
  const [beforeLink, afterLink = ""] = t("chat.modelMissing.notice", { missing: missingLabels(t, configMissing), settings: "\n" }).split("\n");

  return (
    <div className="grid h-full min-h-0 content-start overflow-auto xl:content-stretch xl:grid-cols-[13rem_minmax(0,1fr)_minmax(17rem,23rem)] xl:overflow-hidden">
      <aside className="flex min-h-0 flex-col border-b xl:border-r xl:border-b-0">
        <div className="flex items-center justify-between p-4">
          <h1 className="font-display text-lg font-semibold">{t("experience.list.title")}</h1>
          <Button size="sm" variant="outline" onClick={startNew} disabled={list === null}>
            <Plus /> {t("experience.list.new")}
          </Button>
        </div>
        {listError !== null && (
          <div className="mx-2 mb-2 rounded-md border border-destructive/40 p-3 text-sm">
            <p className="text-destructive">{t("experience.list.loadFailed", { reason: errorText(t, listError) })}</p>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => refreshList(list === null)}>
              {t("common.retry")}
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
          <p className="px-4 text-sm text-muted-foreground">{t("experience.list.empty")}</p>
        )}
        {list !== null && list.length > 0 && (
          <ul className="max-h-52 min-h-0 flex-1 divide-y overflow-y-auto px-3 pb-3 xl:max-h-none">
            {list.map((item) => {
              const selected = item.id === (loadingId ?? current.id);
              const count = item.highlights.length;
              const [primary, secondary] = experienceIdentityFields(item.type).map(({ key }) => item[key]);
              const subtitle = primary && (secondary || (item.type === "intern" ? t("experience.list.noTitle") : ""));
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => loadExperience(item.id)}
                    aria-current={selected}
                    className={cn(
                      "w-full border-l-2 border-transparent px-3 py-3 text-left text-sm transition-colors hover:bg-accent",
                      selected && "border-primary bg-accent",
                    )}
                  >
                    <div className="truncate font-medium">{primary || secondary || t("experience.unnamed")}</div>
                    {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span>{typeLabel(item.type, t)}</span><span aria-hidden>·</span>
                      {count > 0 ? t("experience.list.highlightCount", { count }) : t("experience.list.notDistilled")}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <section className="flex min-h-0 flex-col">
        {list === null && listError !== null ? null : list === null || loadingId !== null ? (
          <div className="min-h-0 flex-1 space-y-6 p-6" aria-busy="true" aria-label={t("experience.form.loading")}>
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
          <div className="min-h-0 flex-1 space-y-8 px-4 py-6 sm:px-6 xl:overflow-y-auto">
            <div className="grid grid-cols-6 gap-3">
              <fieldset className="col-span-full mb-2">
                <legend className="mb-2 text-sm font-medium">{t("experience.form.type")}</legend>
                <div className="flex flex-wrap gap-1">
                  {(["intern", "project"] as const).map((type) => {
                    const Icon = type === "intern" ? BriefcaseBusiness : FolderOpen;
                    return (
                      <label key={type} className="cursor-pointer">
                        <input type="radio" name="experience-type" value={type} checked={current.type === type} onChange={() => update({ type })} className="peer sr-only" />
                        <span className="flex items-center gap-2 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground peer-checked:border-primary peer-checked:bg-accent peer-checked:text-foreground peer-focus-visible:outline-2">
                          <Icon className="size-4" />{typeLabel(type, t)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              {experienceIdentityFields(current.type).map(({ key, label }) => (
                <div key={key} className="col-span-3 space-y-1.5">
                  <Label htmlFor={`exp-${key}`}>{t(label)}</Label>
                  <Input id={`exp-${key}`} value={current[key]} onChange={(e) => update({ [key]: e.target.value })} />
                </div>
              ))}
              <div className="col-span-3 space-y-1.5 sm:col-span-2">
                <Label htmlFor="exp-start">{t("experience.form.start")}</Label>
                <Input id="exp-start" value={current.startDate} onChange={(e) => update({ startDate: e.target.value })} placeholder={t("experience.form.startPlaceholder")} />
              </div>
              <div className="col-span-3 space-y-1.5 sm:col-span-2">
                <Label htmlFor="exp-end">{t("experience.form.end")}</Label>
                <Input id="exp-end" value={current.endDate} onChange={(e) => update({ endDate: e.target.value })} placeholder={t("experience.form.endPlaceholder")} />
              </div>
              <div className="col-span-6 space-y-1.5 sm:col-span-2">
                <Label htmlFor="exp-location">{t("experience.form.location")}</Label>
                <Input id="exp-location" value={current.location} onChange={(e) => update({ location: e.target.value })} placeholder={t("experience.form.locationPlaceholder")} />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="exp-raw">{t("experience.form.raw")}</Label>
              <Textarea
                id="exp-raw"
                value={current.rawInput}
                onChange={(e) => update({ rawInput: e.target.value })}
                placeholder={t("experience.form.rawPlaceholder")}
                className="h-36 resize-none"
              />
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  {t(hasHighlights ? "experience.form.rawHintReplace" : "experience.form.rawHint")}
                </p>
                <Button
                  onClick={extract}
                  disabled={sending || current.rawInput.trim() === ""}
                  variant={hasHighlights ? "outline" : "default"}
                >
                  <Sparkles /> {t(sending ? "experience.form.distilling" : hasHighlights ? "experience.form.distillAgain" : "experience.form.distill")}
                </Button>
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-semibold">{t("experience.highlights.title")}</h2>
                <span className="text-sm text-muted-foreground">{t("experience.highlights.count", { count: current.highlights.length })}</span>
                {missingNumbers > 0 && (
                  <Badge variant="outline" className="border-warning/50 text-warning">
                    <TriangleAlert /> {t("experience.highlights.missingNumbers", { count: missingNumbers })}
                  </Badge>
                )}
                <Button size="sm" variant="ghost" className="ml-auto" onClick={addHighlight}>
                  <Plus /> {t("experience.highlights.add")}
                </Button>
              </div>

              {hasHighlights ? (
                <div className="mt-3 divide-y border-y">
                  {current.highlights.map((h, i) => (
                    <HighlightCard
                      key={h.id ?? i}
                      index={i}
                      highlight={h}
                      open={openCard === i}
                      onToggle={() => setOpenCard(openCard === i ? null : i)}
                      onChange={(patch) => updateHighlight(i, patch)}
                      onRemove={() => removeHighlight(i)}
                      onMention={() => chatRef.current?.mention(mentionItem(h, i, t))}
                    />
                  ))}
                </div>
              ) : (
                <div className="mt-3 border-t py-5">
                  <div className="font-medium">{t("experience.highlights.emptyTitle")}</div>
                  <p className="mt-1 text-sm text-muted-foreground">{t("experience.highlights.emptyHint")}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {list !== null && <div className="flex shrink-0 items-center gap-3 border-t bg-card/60 px-6 py-3">
          {current.id && (
            <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={deleteCurrent} disabled={saving || loadingId !== null}>
              <Trash2 /> {t("experience.footer.delete")}
            </Button>
          )}
          <span className="ml-auto text-sm text-muted-foreground" aria-live="polite">
            {t(isDirty ? "experience.footer.dirty" : current.id ? "experience.footer.saved" : "experience.footer.fresh")}
          </span>
          <Button variant={hasHighlights ? "default" : "outline"} onClick={save} disabled={saving || !isDirty || loadingId !== null}>
            {t(saving ? "experience.footer.saving" : "experience.footer.save")}
          </Button>
        </div>}
      </section>

      <aside className="flex h-[32rem] min-h-0 flex-col border-t bg-muted/40 xl:h-auto xl:border-t-0 xl:border-l">
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
          <span className="font-medium">{t("experience.chat.title")}</span>
          {current.chatHistory.length > 0 && (
            <button
              type="button"
              onClick={clearChatHistory}
              disabled={sending}
              className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              {t("experience.chat.clear")}
            </button>
          )}
        </div>
        {configMissing.length > 0 && (
          <p role="status" className="mx-4 mt-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
            {beforeLink}
            <Link href="/settings" className="font-medium underline underline-offset-4">
              {t("chat.modelMissing.settingsLink")}
            </Link>
            {afterLink}
          </p>
        )}
        {list !== null && <ChatPanel
          ref={chatRef}
          className="min-h-0 flex-1"
          messages={current.chatHistory}
          onSend={sendChat}
          sending={sending}
          placeholder={t("experience.chat.placeholder")}
          emptyHint={
            <p className="mt-10 px-4 text-center text-sm text-muted-foreground">
              {t("experience.chat.emptyHint")}
            </p>
          }
          mentionables={current.highlights.map((h, i) => mentionItem(h, i, t))}
          isHidden={isExtractMessage}
          beforeMessage={(i) => {
            const activity = activities[i];
            return activity ? (
              <InlineActivity view={activity.view} phrases={CHAT_ACTIVITY} live={false} connectionLost={activity.connectionLost} />
            ) : null;
          }}
          pending={<InlineActivity view={liveView} phrases={livePhrases} live />}
          scrollKey={liveView.lastSeq}
        />}
      </aside>
    </div>
  );
}

/** How a highlight is named in the chat's @ list; its id is its position in the list. */
function mentionItem(highlight: Highlight, index: number, t: Translate): MentionItem {
  return { id: String(index), label: highlightMentionLabel(highlight.title, index, t) };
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
  const t = useT();
  const [tagInput, setTagInput] = useState("");
  const noNumber = highlight.quantify.trim() === "";
  const bodyId = `highlight-${index}-body`;

  function addTag() {
    const tag = tagInput.trim();
    if (!tag) return;
    if (!highlight.tags.includes(tag)) onChange({ tags: [...highlight.tags, tag] });
    setTagInput("");
  }

  function removeTag(tag: string) {
    onChange({ tags: highlight.tags.filter((other) => other !== tag) });
  }

  return (
    <div className="min-w-0">
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={bodyId} className="block w-full min-w-0 px-1 py-4 text-left hover:bg-muted">
        <div className="flex items-center gap-2">
          <span className="min-w-0 truncate font-medium">{highlight.title || t("experience.highlight.unnamed")}</span>
          {noNumber && <Badge variant="outline" className="border-warning/50 text-warning">{t("experience.highlight.noNumbers")}</Badge>}
          <ChevronDown
            aria-hidden
            className={cn("ml-auto size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")}
          />
        </div>
        {!open && <p className="mt-1 truncate text-sm text-muted-foreground">{highlight.resumeBullet || t("experience.highlight.noBullet")}</p>}
      </button>
      {open && (
        <div id={bodyId} className="space-y-4 pb-5">
          <div className="space-y-1.5">
            <Label htmlFor={`highlight-${index}-title`}>{t("experience.highlight.title")}</Label>
            <Input id={`highlight-${index}-title`} value={highlight.title} onChange={(e) => onChange({ title: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`highlight-${index}-bullet`}>
              {t("experience.highlight.bullet")} <span className="font-normal text-muted-foreground">{t("experience.highlight.bulletHint")}</span>
            </Label>
            <Textarea
              id={`highlight-${index}-bullet`}
              value={highlight.resumeBullet}
              onChange={(e) => onChange({ resumeBullet: e.target.value })}
              className="min-h-16 resize-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            {STARQ_FIELDS.map((field) => {
              // An empty number is worth a nudge, not an error: amber, and never aria-invalid.
              const empty = field.key === "quantify" && noNumber;
              const id = `highlight-${index}-${field.key}`;
              return (
                <div key={field.key} className={cn("space-y-1.5", field.key === "quantify" && "col-span-2")}>
                  <Label htmlFor={id}>
                    {t(field.label)} <span className="font-normal text-muted-foreground">{t(field.hint)}</span>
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
                      {t("experience.highlight.numbersHint")}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="space-y-2">
            <Label htmlFor={`highlight-${index}-tag`}>{t("experience.highlight.tags")}</Label>
            <div className="flex flex-wrap items-center gap-2">
              {highlight.tags.map((tag) => (
                <Badge key={tag} variant="secondary" className="gap-1">
                  {tag}
                  <button type="button" aria-label={t("experience.highlight.removeTag", { tag })} onClick={() => removeTag(tag)}>
                    <X className="size-3" />
                  </button>
                </Badge>
              ))}
              <Input
                id={`highlight-${index}-tag`}
                className="h-7 w-36 text-sm"
                placeholder={t("experience.highlight.tagPlaceholder")}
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
              <AtSign /> {t("experience.highlight.askModel")}
            </Button>
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={onRemove}>
              <Trash2 /> {t("experience.highlight.remove")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
