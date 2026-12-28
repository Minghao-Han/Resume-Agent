"use client";

import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { cn } from "cn";
import { CircleCheck, CircleX, Database, Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { DatabaseSettingsCard } from "@/components/DatabaseSettingsCard";
import { SettingsRow as Row } from "@/components/SettingsRow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, apiPost, apiPut } from "@/lib/apiClient";
import { useReportDirty } from "@/lib/unsavedChanges";
import type { LlmSettingsView } from "@/lib/settings/llmSettings";
import {
  LLM_SETTINGS_SAVED_EVENT, TIER_FIELDS, changedFields, formErrors, formFromView, keyPlaceholder, keyReentryHint, llmSectionStatus,
  loadErrorText, missingLabels, parseLlmSettingsView, parseTestResults, saveErrorText, testDisabledNote, testErrorText, testResultLines,
  type SectionStatus, type SettingsForm, type TierResultLine,
} from "@/lib/settings/settingsView";

const SETTINGS_PATH = "/api/settings/llm";

const SECTIONS = [
  { key: "llm", label: "模型", icon: PlugZap },
  { key: "database", label: "数据存在哪", icon: Database },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

const LOADING_STATUS: SectionStatus = { attention: false, text: "读取中…" };
const FAILED_STATUS: SectionStatus = { attention: true, text: "读取失败" };

export default function SettingsPage() {
  const [section, setSection] = useState<SectionKey>("llm");
  const [view, setView] = useState<LlmSettingsView | null>(null);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<TierResultLine[]>([]);
  // A field's error shows once the user has left it, or after a save attempt.
  const [touched, setTouched] = useState<Partial<Record<keyof SettingsForm, boolean>>>({});
  const [attempted, setAttempted] = useState(false);
  const [databaseDirty, setDatabaseDirty] = useState(false);
  const [databaseStatus, setDatabaseStatus] = useState<SectionStatus>(LOADING_STATUS);
  // Bumped when a save starts: a test that began before it reports on an old configuration.
  const saveCount = useRef(0);

  const changed = view && form ? changedFields(form, view) : [];
  const dirty = changed.length > 0;
  useReportDirty(dirty || databaseDirty);

  useEffect(() => {
    apiGet<unknown>(SETTINGS_PATH)
      .then((data) => {
        const loaded = parseLlmSettingsView(data);
        setView(loaded);
        setForm(formFromView(loaded));
      })
      .catch((err: unknown) => setLoadError(loadErrorText(err)));
  }, []);

  const statuses: Record<SectionKey, SectionStatus> = {
    llm: loadError ? FAILED_STATUS : view ? llmSectionStatus(view, dirty) : LOADING_STATUS,
    database: databaseStatus,
  };

  function renderModelCard() {
    const header = (
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugZap className="size-4 text-primary" /> 模型
        </CardTitle>
        <CardDescription>应用用三档模型分工：简单的步骤用便宜的，写正文用最好的。</CardDescription>
      </CardHeader>
    );

    if (loadError) {
      return (
        <Card>
          {header}
          <CardContent>
            <Alert variant="destructive">
              <CircleX />
              <AlertTitle>没读到模型设置</AlertTitle>
              <AlertDescription>{loadError}</AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      );
    }
    if (!view || !form) {
      return (
        <Card>
          {header}
          <CardContent className="space-y-5" aria-busy="true">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <div className="grid gap-4 sm:grid-cols-3">
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
            </div>
          </CardContent>
        </Card>
      );
    }

    // Narrowed copies: the handlers below are closures, which lose the narrowing of the state variables.
    const current = form;
    const saved = view;
    const errors = formErrors(current);
    const shownError = (field: keyof SettingsForm) => (touched[field] || attempted ? errors[field] : undefined);
    const reentryHint = keyReentryHint(current, saved);
    const testNote = testDisabledNote(current, saved);

    async function save() {
      setAttempted(true);
      if (Object.keys(errors).length > 0) {
        toast.error("没有保存：有内容需要先改", { description: "标红的输入框下面写了原因。" });
        return;
      }
      saveCount.current += 1;
      setSaving(true);
      try {
        const next = parseLlmSettingsView(await apiPut<unknown>(SETTINGS_PATH, current));
        setView(next);
        setForm(formFromView(next));
        setResults([]);
        setTouched({});
        setAttempted(false);
        toast.success("模型设置已保存", {
          description: next.missing.length > 0 ? `还缺 ${missingLabels(next.missing)}，生成简历前记得补上。` : "下次生成简历时生效。",
        });
        window.dispatchEvent(new Event(LLM_SETTINGS_SAVED_EVENT));
      } catch (err) {
        toast.error(saveErrorText(err), { description: reentryHint ?? undefined });
      } finally {
        setSaving(false);
      }
    }

    async function test() {
      const startedAt = saveCount.current;
      setTesting(true);
      setResults([]);
      try {
        const lines = testResultLines(parseTestResults(await apiPost<unknown>(`${SETTINGS_PATH}/test`, {})), saved);
        if (saveCount.current === startedAt) setResults(lines);
      } catch (err) {
        if (saveCount.current === startedAt) {
          setResults([]);
          toast.error(testErrorText(err));
        }
      } finally {
        setTesting(false);
      }
    }

    const bind = (name: keyof SettingsForm) => ({
      value: current[name],
      disabled: saving,
      "aria-invalid": shownError(name) !== undefined,
      onBlur: () => setTouched((fields) => ({ ...fields, [name]: true })),
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        setForm((fields) => (fields ? { ...fields, [name]: value } : fields));
      },
    });

    return (
      <Card>
        {header}
        <CardContent className="space-y-5">
          {saved.missing.length > 0 && (
            <p className="text-sm text-warning">还缺 {missingLabels(saved.missing)}。补全并保存后才能生成简历。</p>
          )}
          <Row
            label="接口地址"
            changed={changed.includes("baseUrl")}
            error={shownError("baseUrl")}
            hint="兼容 OpenAI 格式的接口，如 https://example.com/v1。留空则使用 OpenAI 官方地址。"
          >
            <Input placeholder="留空则使用 OpenAI 官方地址" {...bind("baseUrl")} />
          </Row>
          <Row
            label="API 密钥"
            changed={changed.includes("apiKey")}
            error={shownError("apiKey")}
            hint={reentryHint ?? "保存后只显示末四位，不会再完整展示。"}
            hintTone={reentryHint ? "warning" : "muted"}
          >
            <Input type="password" autoComplete="new-password" placeholder={keyPlaceholder(saved)} {...bind("apiKey")} />
          </Row>
          <div className="grid gap-4 sm:grid-cols-3" aria-live="polite">
            {TIER_FIELDS.map(({ tier, field, label, hint }) => {
              // A result describes the saved model name, so it is hidden once the field no longer shows that name.
              const result = results.find((line) => line.tier === tier && line.model === current[field]);
              return (
                <Row
                  key={tier}
                  label={label}
                  changed={changed.includes(field)}
                  error={shownError(field)}
                  hint={testing ? (
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="size-3 animate-spin" /> 测试中…
                    </span>
                  ) : result ? (
                    <span className={cn("flex items-start gap-1.5", result.ok ? "text-success" : "text-destructive")}>
                      {result.ok ? <CircleCheck className="mt-0.5 size-3 shrink-0" /> : <CircleX className="mt-0.5 size-3 shrink-0" />}
                      <span className="min-w-0 break-words">{result.text}</span>
                    </span>
                  ) : hint}
                >
                  <Input className="font-mono text-xs" {...bind(field)} />
                </Row>
              );
            })}
          </div>
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-3 border-t">
          <span className="mr-auto text-sm text-muted-foreground">{dirty ? "有未保存的修改" : "所有修改已保存"}</span>
          {testNote && <span className="text-xs text-muted-foreground">{testNote}</span>}
          <Button type="button" variant="outline" onClick={test} disabled={testing || testNote !== null}>
            {testing && <Loader2 className="animate-spin" />} 测试连接
          </Button>
          <Button type="button" onClick={save} disabled={saving || !dirty}>
            {saving && <Loader2 className="animate-spin" />} {saving ? "保存中…" : "保存"}
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <div className="grid h-full grid-cols-[15rem_1fr]">
      <aside className="flex min-h-0 flex-col border-r">
        <div className="p-4">
          <h1 className="font-display text-lg font-semibold">设置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">只保存在你的电脑上</p>
        </div>
        <ul className="space-y-1 px-2">
          {SECTIONS.map(({ key, label, icon: Icon }) => {
            const status = statuses[key];
            return (
              <li key={key}>
                <button
                  type="button"
                  onClick={() => setSection(key)}
                  aria-current={section === key ? "true" : undefined}
                  className={cn(
                    "flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent",
                    section === key && "bg-accent",
                  )}
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{label}</span>
                    <span className={cn("block truncate text-xs", status.attention ? "text-warning" : "text-muted-foreground")} title={status.text}>
                      {status.text}
                    </span>
                  </span>
                  {status.attention && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="min-h-0 overflow-y-auto">
        <div className="max-w-3xl px-8 py-8">
          {/* Both sections stay mounted so switching between them keeps unsaved edits and test results. */}
          <div hidden={section !== "llm"}>{renderModelCard()}</div>
          <div hidden={section !== "database"}>
            <DatabaseSettingsCard onDirtyChange={setDatabaseDirty} onStatusChange={setDatabaseStatus} />
          </div>
        </div>
      </section>
    </div>
  );
}
