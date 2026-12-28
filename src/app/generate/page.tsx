"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import Link from "next/link";
import CodeMirror from "@uiw/react-codemirror";
import { cn } from "cn";
import { ArrowLeft, Code, Download, FileSearch, Loader2, RefreshCw, Save, TriangleAlert, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { ChatPanel, type ChatMessage } from "@/components/ChatPanel";
import { useConfirm } from "@/components/ConfirmDialog";
import { RunProgress } from "@/components/RunProgress";
import { TypstPreview } from "@/components/TypstPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { streamGeneration, type GenerateRequest } from "@/lib/generateClient";
import { generateErrorOutcome, resultMessage, usageLine } from "@/lib/generatePageView";
import type { GenerationResult, WireEvent } from "@/lib/generationEvents";
import { initialRunView, reduceRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";
import { compileTypstPdf, downloadPdfBytes } from "@/lib/typstClient";
import { sanitizeFilename } from "@/lib/sanitizeFilename";
import { typstLanguage } from "@/lib/typstLanguage";
import { useIsDarkMode } from "@/lib/useIsDarkMode";
import { ApiError, apiGet, apiPost, apiPutBinary } from "@/lib/apiClient";
import { useReportDirty } from "@/lib/unsavedChanges";

type TemplateSummary = { id: string; name: string; isDefault: boolean };

function looksLikeUrl(text: string) {
  return /^https?:\/\//i.test(text.trim());
}

function reason(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "未知原因";
}

/** The white page shown while the first resume is being written; white in both themes, like the PDF. */
function SheetSkeleton() {
  return (
    <div
      className="aspect-[210/297] w-full max-w-xl space-y-6 rounded-sm bg-white p-10 shadow-lg ring-1 ring-black/5 [&_[data-slot=skeleton]]:bg-neutral-200"
      role="status"
      aria-label="正在生成简历"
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
  const [templatesError, setTemplatesError] = useState<string | null>(null);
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

  const isDirty = typstSource !== "" && typstSource !== savedTypstSnapshot;
  useReportDirty(isDirty);

  useEffect(() => {
    let cancelled = false;
    apiGet<TemplateSummary[]>("/api/templates").then(
      (list) => {
        if (cancelled) return;
        setTemplates(list);
        const def = list.find((t) => t.isDefault) ?? list[0];
        if (def) setTemplateId(def.id);
      },
      (err) => {
        if (cancelled) return;
        setTemplates([]);
        setTemplatesError(reason(err));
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
      setMessages((m) => [...m, { role: "assistant", content: resultMessage(result) }]);
    } else {
      const text = resultMessage(result);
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
        toast.error(outcome.message);
        setMessages((m) => [...m, { role: "assistant", content: `⚠️ ${outcome.message}` }]);
      }
    } finally {
      if (!controller.signal.aborted) setGenerating(false);
    }
  }

  async function generate() {
    if (!jdText.trim() || !templateId) return;
    if (isDirty) {
      const discard = await confirm({
        title: "当前这份简历还没保存",
        description: "重新生成会替换掉它，包括你通过对话做的修改。这一步无法撤销。",
        confirmLabel: "放弃并重新生成",
        cancelLabel: "继续编辑",
      });
      if (!discard) return;
    }
    setMessages([{ role: "user", content: looksLikeUrl(jdText) ? `JD URL: ${jdText}` : `JD:\n${jdText}` }]);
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
    const name = label.trim() || `简历 ${new Date().toLocaleString()}`;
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
      const pdfBytes = await compileTypstPdf(typstSource);
      await apiPutBinary(`/api/resumes/${created.id}/pdf`, pdfBytes as BodyInit, "application/pdf");
      setSavedTypstSnapshot(typstSource);
      toast.success(`已保存「${name}」`, { description: "可以在「历史简历」里找到它。" });
    } catch (err) {
      toast.error(`没保存上：${err instanceof ApiError ? err.message : reason(err)}`, {
        description: "这份简历还在页面上，可以再试一次。",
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
      toast.error(`PDF 没生成出来：${reason(err)}`, { description: "先看看预览里的编译错误，改好后再下载。" });
    }
  }

  const hasResult = typstSource !== "";
  const showSource = leftView === "source" && hasResult;
  const noTemplates = templates !== null && templates.length === 0 && templatesError === null;

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(22rem,28rem)_1fr]">
      <section className="flex min-h-0 flex-col gap-5 overflow-y-auto border-r p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold">生成简历</h1>
            <p className="mt-1 text-sm text-muted-foreground">贴上职位描述，选一个模板，剩下的交给模型。</p>
          </div>
          {hasResult && (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => setLeftView((v) => (v === "chat" ? "source" : "chat"))}
            >
              {showSource ? <ArrowLeft /> : <Code />}
              {showSource ? "返回对话" : "编辑 Typst 源码"}
            </Button>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="generate-template">模板</Label>
          {templates === null ? (
            <Skeleton className="h-9 w-full" />
          ) : (
            <Select value={templateId} onValueChange={setTemplateId} disabled={generating || templates.length === 0}>
              <SelectTrigger id="generate-template" className="w-full">
                <SelectValue placeholder={templatesError ? "模板没加载出来" : "还没有模板"} />
              </SelectTrigger>
              <SelectContent>
                {templates.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                    {t.isDefault ? "（默认）" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {templatesError && (
            <p className="text-sm text-destructive" role="alert">
              模板没加载出来：{templatesError}{" "}
              <button type="button" className="font-medium underline underline-offset-4" onClick={retryTemplates}>
                再试一次
              </button>
            </p>
          )}
          {noTemplates && (
            <p className="text-sm text-muted-foreground">
              还没有可用的简历模板。先去
              <Link href="/templates" className="mx-1 font-medium text-primary underline-offset-4 hover:underline">
                模板编辑
              </Link>
              创建一个，再回来生成。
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
              <Label htmlFor="generate-jd">职位描述</Label>
              <Textarea
                id="generate-jd"
                value={jdText}
                onChange={(e) => setJdText(e.target.value)}
                disabled={generating}
                placeholder="粘贴职位描述的全文，或者贴一个职位链接（以 http(s):// 开头）"
                className="h-44 resize-none"
                aria-describedby="generate-jd-hint"
              />
              <p id="generate-jd-hint" className="text-xs text-muted-foreground">
                {jdText === ""
                  ? "内容越完整，挑选的经历越贴合。"
                  : looksLikeUrl(jdText)
                    ? "会当作职位链接去读取；打不开的话请直接粘贴正文。"
                    : `${jdText.length} 字`}
              </p>
            </div>

            {configMissing.length > 0 && (
              <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" role="status">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <p>
                  模型配置不完整（缺少：{missingLabels(configMissing)}）。
                  <Link href="/settings" className="font-medium text-primary underline-offset-4 hover:underline">
                    去设置
                  </Link>
                  补全后再点生成。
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
              {generating ? "生成中…" : hasResult ? "重新生成" : "生成简历"}
            </Button>

            {configMissing.length === 0 && <RunProgress key={runKey} view={runView} connectionLost={connectionLost} />}

            <ChatPanel
              className="min-h-64 flex-1 rounded-lg border bg-card"
              messages={messages}
              onSend={sendChat}
              sending={generating}
              placeholder={hasResult ? "继续对话调整简历…" : "先生成一次简历，之后可以继续对话调整"}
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
                placeholder="简历名称（默认按岗位-公司）"
                aria-label="简历名称"
                className="max-w-xs bg-background"
              />
              <span aria-live="polite">
                {isDirty ? (
                  <Badge variant="outline">未保存</Badge>
                ) : (
                  <Badge variant="outline" className="border-success/50 text-success">已保存</Badge>
                )}
              </span>
              <div className="ml-auto flex gap-2">
                <Button variant="outline" onClick={download}>
                  <Download /> 下载 PDF
                </Button>
                <Button onClick={save} disabled={saving || !isDirty}>
                  {saving ? <Loader2 className="animate-spin" /> : <Save />}
                  {saving ? "保存中…" : "保存"}
                </Button>
              </div>
            </>
          ) : (
            <span className="text-sm text-muted-foreground">预览</span>
          )}
        </div>

        {(company || targetRole || lastResult) && (
          <div className="shrink-0 space-y-0.5 border-b px-6 py-2 text-xs text-muted-foreground">
            {(company || targetRole) && (
              <div>
                识别到目标：{company || "（未知公司）"} · {targetRole || "（未知岗位）"}
              </div>
            )}
            {lastResult && <div className="tabular-nums">{usageLine(lastResult)}</div>}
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
              <SheetSkeleton />
            ) : (
              <div className="mt-24 flex max-w-xs flex-col items-center text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
                  <FileSearch className="size-5" />
                </span>
                <div className="mt-4 font-display text-lg font-semibold">简历会显示在这里</div>
                <p className="mt-1 text-sm text-muted-foreground">在左边贴上职位描述，点「生成简历」。</p>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
