"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import Link from "next/link";
import CodeMirror from "@uiw/react-codemirror";
import { cn } from "cn";
import { ArrowLeft, Code, Download, FileSearch, Loader2, RefreshCw, Save, TriangleAlert, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { ChatPanel, type ChatMessage } from "@/components/ChatPanel";
import { useConfirm } from "@/components/ConfirmDialog";
import { caughtErrorInfo, caughtErrorText, useI18n } from "@/components/I18nProvider";
import { RunProgress } from "@/components/RunProgress";
import { TypstPreview } from "@/components/TypstPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { errorDetail, errorText, type ErrorInfo } from "@/lib/errors";
import { streamGeneration, type GenerateRequest } from "@/lib/generateClient";
import { GENERATE_STAND_IN, generateErrorOutcome, isGenerateMessage, resultMessage, usageLine } from "@/lib/generatePageView";
import type { GenerationResult, WireEvent } from "@/lib/generationEvents";
import { initialRunView, reduceRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";
import { compileTypstPdf, downloadPdfBytes } from "@/lib/typstClient";
import { sanitizeFilename } from "@/lib/sanitizeFilename";
import { typstLanguage } from "@/lib/typstLanguage";
import { useIsDarkMode } from "@/lib/useIsDarkMode";
import { apiGet, apiPost, apiPutBinary } from "@/lib/apiClient";
import { useReportDirty } from "@/lib/unsavedChanges";

type TemplateSummary = { id: string; name: string; isDefault: boolean };

function looksLikeUrl(text: string) {
  return /^https?:\/\//i.test(text.trim());
}

const DATE_LOCALES = { zh: "zh-CN", en: "en-US" } as const;

/** The white page shown while the first resume is being written; white in both themes, like the PDF. */
function SheetSkeleton({ label }: { label: string }) {
  return (
    <div
      className="aspect-[210/297] w-full max-w-xl space-y-6 rounded-sm bg-white p-10 shadow-lg ring-1 ring-black/5 [&_[data-slot=skeleton]]:bg-neutral-200"
      role="status"
      aria-label={label}
    >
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
  );
}

export default function GeneratePage() {
  const [jdText, setJdText] = useState("");
  // null while the list is loading.
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [templatesError, setTemplatesError] = useState<ErrorInfo | null>(null);
  const [templatesAttempt, setTemplatesAttempt] = useState(0);
  const [templateId, setTemplateId] = useState("");
  const [typstSource, setTypstSource] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [generating, setGenerating] = useState(false);
  const [runView, dispatch] = useReducer(reduceRunView, initialRunView);
  // Bumped per request so the progress panel forgets the previous run's expand/collapse choices.
  const [runKey, setRunKey] = useState(0);
  const [connectionLost, setConnectionLost] = useState(false);
  const [configMissing, setConfigMissing] = useState<string[]>([]);
  const [lastResult, setLastResult] = useState<GenerationResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [label, setLabel] = useState("");
  const [labelEdited, setLabelEdited] = useState(false);
  const [company, setCompany] = useState("");
  const [targetRole, setTargetRole] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedTypstSnapshot, setSavedTypstSnapshot] = useState("");
  const [leftView, setLeftView] = useState<"chat" | "source">("chat");
  const isDark = useIsDarkMode();
  const confirm = useConfirm();
  const { t, locale } = useI18n();

  const isDirty = typstSource !== "" && typstSource !== savedTypstSnapshot;
  useReportDirty(isDirty);

  useEffect(() => {
    let cancelled = false;
    apiGet<TemplateSummary[]>("/api/templates").then(
      (list) => {
        if (cancelled) return;
        setTemplates(list);
        const def = list.find((item) => item.isDefault) ?? list[0];
        if (def) setTemplateId(def.id);
      },
      (err) => {
        if (cancelled) return;
        setTemplates([]);
        setTemplatesError(caughtErrorInfo(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [templatesAttempt]);

  function retryTemplates() {
    setTemplates(null);
    setTemplatesError(null);
    setTemplatesAttempt((n) => n + 1);
  }

  // Default the resume name to "岗位title-公司名字" (or whichever of the two
  // is known) as soon as the AI detects them, so multiple generated resumes
  // stay distinguishable without the user having to type a name themselves —
  // but only while they haven't typed a custom one, so this never clobbers
  // an edit once they've made one.
  useEffect(() => {
    if (labelEdited) return;
    if (!company && !targetRole) return;
    setLabel(targetRole && company ? `${targetRole}-${company}` : targetRole || company);
  }, [company, targetRole, labelEdited]);

  // Leaving the page stops reading the stream; the server finishes the run and drops the result.
  useEffect(() => () => abortRef.current?.abort(), []);

  function applyResult(result: GenerationResult) {
    if (result.status === "succeeded") {
      if (result.typstSource) setTypstSource(result.typstSource);
      if (result.company) setCompany(result.company);
      if (result.role) setTargetRole(result.role);
      setLastResult(result);
      setMessages((m) => [...m, { role: "assistant", content: resultMessage(result, t) }]);
    } else {
      const text = resultMessage(result, t);
      setMessages((m) => [...m, { role: "assistant", content: text }]);
      toast.error(text);
    }
  }

  async function run(request: GenerateRequest) {
    const controller = new AbortController();
    abortRef.current = controller;
    setConfigMissing([]);
    setConnectionLost(false);
    setRunKey((k) => k + 1);
    setGenerating(true);
    // The same pure reducer as the panel, folded locally so the final result is at hand when the stream ends.
    let view: RunView = initialRunView;
    let runStarted = false;
    const onEvent = (event: WireEvent) => {
      if (event.type === "RUN_STARTED") runStarted = true;
      view = reduceRunView(view, event);
      dispatch(event);
    };
    try {
      await streamGeneration(request, onEvent, { signal: controller.signal });
      if (view.result) applyResult(view.result);
    } catch (err) {
      if (controller.signal.aborted) return;
      const outcome = generateErrorOutcome(err, runStarted);
      if ("missing" in outcome) {
        setConfigMissing(outcome.missing);
      } else {
        setConnectionLost(outcome.connectionLost);
        const text = errorText(t, outcome.error);
        toast.error(text);
        setMessages((m) => [...m, { role: "assistant", content: `⚠️ ${text}` }]);
      }
    } finally {
      if (!controller.signal.aborted) setGenerating(false);
    }
  }

  async function generate() {
    if (!jdText.trim() || !templateId) return;
    if (isDirty) {
      const discard = await confirm({
        title: t("generate.regenerateConfirm.title"),
        description: t("generate.regenerateConfirm.description"),
        confirmLabel: t("generate.regenerateConfirm.confirm"),
        cancelLabel: t("generate.regenerateConfirm.cancel"),
      });
      if (!discard) return;
    }
    // The job description stays in its own box; the conversation starts with a stand-in the chat does not show.
    setMessages([{ role: "user", content: GENERATE_STAND_IN }]);
    await run({ jdText, jdIsUrl: looksLikeUrl(jdText), templateId });
  }

  async function sendChat(text: string) {
    if (!typstSource) return;
    const history = messages;
    setMessages([...history, { role: "user", content: text }]);
    await run({
      jdText, jdIsUrl: looksLikeUrl(jdText), templateId,
      refine: { currentTypstSource: typstSource, message: text, history },
    });
  }

  async function save() {
    if (!typstSource) return;
    setSaving(true);
    const name = label.trim() || t("generate.resume.defaultName", { date: new Date().toLocaleString(DATE_LOCALES[locale]) });
    // A failure while compiling is the Typst compiler's own message, shown as it is; any other is an API error.
    let compiling = false;
    try {
      const created = await apiPost<{ id: string }>("/api/resumes", {
        label: name,
        jdSource: jdText,
        jdIsUrl: looksLikeUrl(jdText),
        company,
        targetRoleTag: targetRole,
        typstSource,
        chatHistory: messages,
      });
      compiling = true;
      const pdfBytes = await compileTypstPdf(typstSource);
      compiling = false;
      await apiPutBinary(`/api/resumes/${created.id}/pdf`, pdfBytes as BodyInit, "application/pdf");
      setSavedTypstSnapshot(typstSource);
      toast.success(t("generate.toast.saved", { name }), { description: t("generate.toast.savedHint") });
    } catch (err) {
      toast.error(t("generate.toast.saveFailed", { reason: compiling ? errorDetail(err) : caughtErrorText(t, err) }), {
        description: t("generate.toast.saveFailedHint"),
      });
    } finally {
      setSaving(false);
    }
  }

  async function download() {
    try {
      const pdfBytes = await compileTypstPdf(typstSource);
      downloadPdfBytes(pdfBytes, `${sanitizeFilename(label)}.pdf`);
    } catch (err) {
      // Nothing here calls the server: a failure is the Typst compiler's own message, shown as it is.
      toast.error(t("generate.toast.pdfFailed", { reason: errorDetail(err) }), { description: t("generate.toast.pdfFailedHint") });
    }
  }

  const hasResult = typstSource !== "";
  const showSource = leftView === "source" && hasResult;
  const noTemplates = templates !== null && templates.length === 0 && templatesError === null;
  // Each of these is one sentence with a link in the middle: the message marks the link's place with a placeholder.
  const [beforeTemplatesLink, afterTemplatesLink = ""] = t("generate.template.none", { templates: "\n" }).split("\n");
  const [beforeSettingsLink, afterSettingsLink = ""] = t("generate.configMissing.text", {
    missing: missingLabels(t, configMissing), settings: "\n",
  }).split("\n");

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(22rem,28rem)_1fr]">
      <section className="flex min-h-0 flex-col gap-5 overflow-y-auto border-r p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold">{t("generate.header.title")}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t("generate.header.subtitle")}</p>
          </div>
          {hasResult && (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => setLeftView((v) => (v === "chat" ? "source" : "chat"))}
            >
              {showSource ? <ArrowLeft /> : <Code />}
              {showSource ? t("generate.header.backToChat") : t("generate.header.editSource")}
            </Button>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="generate-template">{t("generate.template.label")}</Label>
          {templates === null ? (
            <Skeleton className="h-9 w-full" />
          ) : (
            <Select value={templateId} onValueChange={setTemplateId} disabled={generating || templates.length === 0}>
              <SelectTrigger id="generate-template" className="w-full">
                <SelectValue placeholder={templatesError ? t("generate.template.placeholderFailed") : t("generate.template.placeholderEmpty")} />
              </SelectTrigger>
              <SelectContent>
                {templates.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.isDefault ? t("generate.template.defaultOption", { name: item.name }) : item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {templatesError && (
            <p className="text-sm text-destructive" role="alert">
              {t("generate.template.loadFailed", { reason: errorText(t, templatesError) })}{" "}
              <button type="button" className="font-medium underline underline-offset-4" onClick={retryTemplates}>
                {t("common.retry")}
              </button>
            </p>
          )}
          {noTemplates && (
            <p className="text-sm text-muted-foreground">
              {beforeTemplatesLink}
              <Link href="/templates" className="font-medium text-primary underline-offset-4 hover:underline">
                {t("nav.templates")}
              </Link>
              {afterTemplatesLink}
            </p>
          )}
        </div>

        {showSource ? (
          <div className="min-h-64 flex-1 overflow-hidden rounded-lg border">
            <CodeMirror
              value={typstSource}
              height="100%"
              theme={isDark ? "dark" : "light"}
              extensions={[typstLanguage]}
              onChange={(value) => setTypstSource(value)}
              style={{ height: "100%", fontSize: 13 }}
            />
          </div>
        ) : (
          <>
            <div className="space-y-2">
              <Label htmlFor="generate-jd">{t("generate.jd.label")}</Label>
              <Textarea
                id="generate-jd"
                value={jdText}
                onChange={(e) => setJdText(e.target.value)}
                disabled={generating}
                placeholder={t("generate.jd.placeholder")}
                className="h-44 resize-none"
                aria-describedby="generate-jd-hint"
              />
              <p id="generate-jd-hint" className="text-xs text-muted-foreground">
                {jdText === ""
                  ? t("generate.jd.hintEmpty")
                  : looksLikeUrl(jdText)
                    ? t("generate.jd.hintUrl")
                    : t("generate.jd.length", { count: jdText.length })}
              </p>
            </div>

            {configMissing.length > 0 && (
              <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" role="status">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <p>
                  {beforeSettingsLink}
                  <Link href="/settings" className="font-medium text-primary underline-offset-4 hover:underline">
                    {t("generate.configMissing.link")}
                  </Link>
                  {afterSettingsLink}
                </p>
              </div>
            )}

            {/* The backend cannot cancel a run, so the button only reports that one is in progress. */}
            <Button
              variant={hasResult ? "outline" : "default"}
              className="shrink-0"
              onClick={generate}
              disabled={generating || !jdText.trim() || !templateId}
            >
              {generating ? <Loader2 className="animate-spin" /> : hasResult ? <RefreshCw /> : <Wand2 />}
              {generating ? t("generate.actions.generating") : hasResult ? t("generate.actions.regenerate") : t("generate.actions.generate")}
            </Button>

            {configMissing.length === 0 && <RunProgress key={runKey} view={runView} connectionLost={connectionLost} />}

            <ChatPanel
              className="min-h-64 flex-1 rounded-lg border bg-card"
              messages={messages}
              isHidden={isGenerateMessage}
              onSend={sendChat}
              sending={generating}
              placeholder={hasResult ? t("generate.chat.placeholderRefine") : t("generate.chat.placeholderBeforeFirst")}
            />
          </>
        )}
      </section>

      <section className="flex min-h-0 flex-col bg-muted/50">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b bg-card/60 px-6">
          {hasResult ? (
            <>
              <Input
                value={label}
                onChange={(e) => {
                  setLabel(e.target.value);
                  setLabelEdited(true);
                }}
                placeholder={t("generate.resume.namePlaceholder")}
                aria-label={t("generate.resume.nameLabel")}
                className="max-w-xs bg-background"
              />
              <span aria-live="polite">
                {isDirty ? (
                  <Badge variant="outline">{t("generate.resume.unsaved")}</Badge>
                ) : (
                  <Badge variant="outline" className="border-success/50 text-success">{t("generate.resume.saved")}</Badge>
                )}
              </span>
              <div className="ml-auto flex gap-2">
                <Button variant="outline" onClick={download}>
                  <Download /> {t("generate.actions.downloadPdf")}
                </Button>
                <Button onClick={save} disabled={saving || !isDirty}>
                  {saving ? <Loader2 className="animate-spin" /> : <Save />}
                  {saving ? t("generate.actions.saving") : t("generate.actions.save")}
                </Button>
              </div>
            </>
          ) : (
            <span className="text-sm text-muted-foreground">{t("generate.preview.title")}</span>
          )}
        </div>

        {(company || targetRole || lastResult) && (
          <div className="shrink-0 space-y-0.5 border-b px-6 py-2 text-xs text-muted-foreground">
            {(company || targetRole) && (
              <div>
                {t("generate.target.detected", {
                  company: company || t("generate.target.unknownCompany"),
                  role: targetRole || t("generate.target.unknownRole"),
                })}
              </div>
            )}
            {lastResult && <div className="tabular-nums">{usageLine(lastResult, t)}</div>}
          </div>
        )}

        {hasResult ? (
          <TypstPreview
            source={typstSource}
            className={cn("min-h-0 flex-1 p-6 transition-opacity", generating && "opacity-60")}
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto p-8">
            {generating ? (
              <SheetSkeleton label={t("generate.preview.generating")} />
            ) : (
              <div className="mt-24 flex max-w-xs flex-col items-center text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
                  <FileSearch className="size-5" />
                </span>
                <div className="mt-4 font-display text-lg font-semibold">{t("generate.preview.emptyTitle")}</div>
                <p className="mt-1 text-sm text-muted-foreground">{t("generate.preview.emptyHint")}</p>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
