"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import Link from "next/link";
import CodeMirror from "@uiw/react-codemirror";
import { ChatPanel, type ChatMessage } from "@/components/ChatPanel";
import { RunProgress } from "@/components/RunProgress";
import { TypstPreview } from "@/components/TypstPreview";
import { streamGeneration, type GenerateRequest } from "@/lib/generateClient";
import { generateErrorOutcome, resultMessage, usageLine } from "@/lib/generatePageView";
import type { GenerationResult, WireEvent } from "@/lib/generationEvents";
import { initialRunView, reduceRunView, type RunView } from "@/lib/runView";
import { missingLabels } from "@/lib/settings/settingsView";
import { compileTypstPdf, downloadPdfBytes } from "@/lib/typstClient";
import { sanitizeFilename } from "@/lib/sanitizeFilename";
import { typstLanguage } from "@/lib/typstLanguage";
import { useIsDarkMode } from "@/lib/useIsDarkMode";
import { toast } from "@/lib/toast";
import { ApiError, apiGet, apiPost, apiPutBinary } from "@/lib/apiClient";
import { useReportDirty, UNSAVED_CHANGES_MESSAGE } from "@/lib/unsavedChanges";

type TemplateSummary = { id: string; name: string; isDefault: boolean };

function looksLikeUrl(text: string) {
  return /^https?:\/\//i.test(text.trim());
}

export default function GeneratePage() {
  const [jdText, setJdText] = useState("");
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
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

  const isDirty = typstSource !== "" && typstSource !== savedTypstSnapshot;
  useReportDirty(isDirty);

  useEffect(() => {
    apiGet<TemplateSummary[]>("/api/templates").then((list) => {
      setTemplates(list);
      const def = list.find((t) => t.isDefault) ?? list[0];
      if (def) setTemplateId(def.id);
    });
  }, []);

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
      toast(text);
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
        toast(outcome.message);
        setMessages((m) => [...m, { role: "assistant", content: `⚠️ ${outcome.message}` }]);
      }
    } finally {
      if (!controller.signal.aborted) setGenerating(false);
    }
  }

  async function generate() {
    if (!jdText.trim() || !templateId) return;
    if (isDirty && !confirm(UNSAVED_CHANGES_MESSAGE)) return;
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
    try {
      const created = await apiPost<{ id: string }>("/api/resumes", {
        label: label || `简历 ${new Date().toLocaleString()}`,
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
      toast("已保存");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  async function download() {
    const pdfBytes = await compileTypstPdf(typstSource);
    downloadPdfBytes(pdfBytes, `${sanitizeFilename(label)}.pdf`);
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-2">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto border-r border-neutral-200 p-4 dark:border-neutral-800">
        <div className="flex items-center gap-2">
          <label className="flex flex-1 items-center gap-2 text-sm">
            <span className="shrink-0 text-neutral-600 dark:text-neutral-400">使用模板</span>
            <select
              className="input flex-1"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              disabled={templates.length === 0}
            >
              {templates.length === 0 && <option value="">（还没有模板）</option>}
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.isDefault ? " · 默认" : ""}
                </option>
              ))}
            </select>
          </label>
          {typstSource && (
            <button
              type="button"
              className="btn-secondary shrink-0"
              onClick={() => setLeftView((v) => (v === "chat" ? "source" : "chat"))}
            >
              {leftView === "chat" ? "编辑 Typst 源码" : "返回对话"}
            </button>
          )}
        </div>
        {templates.length === 0 && (
          <p className="text-sm text-neutral-500">
            还没有可用的简历模板，先去「模板编辑」页创建一个吧。
          </p>
        )}

        {leftView === "source" && typstSource ? (
          <div className="min-h-0 flex-1 overflow-hidden rounded border border-neutral-200 dark:border-neutral-800">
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
            <textarea
              className="textarea w-full"
              rows={6}
              placeholder="粘贴 JD 文本，或直接粘贴 JD 链接（以 http(s):// 开头会自动识别为 URL）…"
              value={jdText}
              onChange={(e) => setJdText(e.target.value)}
            />
            {configMissing.length > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                模型配置不完整(缺少:{missingLabels(configMissing)})。
                <Link href="/settings" className="underline">
                  去设置
                </Link>
              </p>
            )}
            <button
              type="button"
              className="btn-primary"
              onClick={generate}
              disabled={generating || !jdText.trim() || !templateId}
            >
              {generating ? "生成中…" : typstSource ? "重新生成" : "生成简历"}
            </button>

            {configMissing.length === 0 && <RunProgress key={runKey} view={runView} connectionLost={connectionLost} />}

            <ChatPanel
              className="min-h-0 flex-1 rounded border border-neutral-200 dark:border-neutral-800"
              messages={messages}
              onSend={sendChat}
              sending={generating}
              placeholder={typstSource ? "继续对话调整简历…" : "先生成一次简历，之后可以继续对话调整"}
            />
          </>
        )}
      </div>

      <div className="flex min-h-0 flex-col gap-2 p-4">
        {(company || targetRole) && (
          <div className="text-xs text-neutral-500">
            识别到目标：{company || "（未知公司）"} · {targetRole || "（未知岗位）"}
          </div>
        )}
        {lastResult && <div className="text-xs text-neutral-500">{usageLine(lastResult)}</div>}
        <div className="flex items-center gap-2">
          <input
            className="input flex-1"
            placeholder="简历名称（保存用，默认按岗位-公司自动生成）"
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
              setLabelEdited(true);
            }}
          />
          <button type="button" className="btn-secondary" onClick={download} disabled={!typstSource}>
            下载 PDF
          </button>
          <button type="button" className="btn-primary" onClick={save} disabled={!typstSource || saving}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
        <TypstPreview source={typstSource} className="min-h-0 flex-1" />
      </div>
    </div>
  );
}
