"use client";

import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { toast } from "@/lib/toast";
import { ApiError, apiGet, apiPost, apiPut } from "@/lib/apiClient";
import { useReportDirty } from "@/lib/unsavedChanges";
import type { LlmSettingsView } from "@/lib/settings/llmSettings";
import {
  LLM_SETTINGS_SAVED_EVENT, canTestConnection, changedFields, formFromView, keyPlaceholder, keyReentryHint, loadErrorText,
  missingLabels, parseLlmSettingsView, parseTestResults, testResultLines, type SettingsForm,
} from "@/lib/settings/settingsView";

const SETTINGS_PATH = "/api/settings/llm";

type ResultLine = { ok: boolean; text: string };

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function SettingsPage() {
  const [view, setView] = useState<LlmSettingsView | null>(null);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<ResultLine[]>([]);
  // Bumped when a save starts: a test that began before it reports on an old configuration.
  const saveCount = useRef(0);

  const changed = view && form ? changedFields(form, view) : [];
  useReportDirty(changed.length > 0);

  useEffect(() => {
    apiGet<unknown>(SETTINGS_PATH)
      .then((data) => {
        const loaded = parseLlmSettingsView(data);
        setView(loaded);
        setForm(formFromView(loaded));
      })
      .catch((err: unknown) => setLoadError(loadErrorText(err)));
  }, []);

  if (loadError) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <div className="card text-sm text-red-600">{loadError}</div>
      </div>
    );
  }
  if (!view || !form) return <div className="p-6 text-sm text-neutral-500">加载中…</div>;

  const testable = canTestConnection(form, view);

  function update(field: keyof SettingsForm, value: string) {
    setForm((current) => (current ? { ...current, [field]: value } : current));
  }

  async function save() {
    if (!form) return;
    saveCount.current += 1;
    setSaving(true);
    try {
      const saved = parseLlmSettingsView(await apiPut<unknown>(SETTINGS_PATH, form));
      setView(saved);
      setForm(formFromView(saved));
      setResults([]);
      toast("已保存");
      window.dispatchEvent(new Event(LLM_SETTINGS_SAVED_EVENT));
    } catch (err) {
      toast(errorMessage(err, "保存失败,请重试"));
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    if (!view) return;
    const startedAt = saveCount.current;
    setTesting(true);
    try {
      const lines = testResultLines(parseTestResults(await apiPost<unknown>(`${SETTINGS_PATH}/test`, {})), view);
      if (saveCount.current === startedAt) setResults(lines);
    } catch (err) {
      if (saveCount.current === startedAt) {
        setResults([]);
        toast(errorMessage(err, "测试连接失败,请重试"));
      }
    } finally {
      setTesting(false);
    }
  }

  const bind = (name: keyof SettingsForm) => ({
    value: form[name],
    disabled: saving,
    onChange: (e: ChangeEvent<HTMLInputElement>) => update(name, e.target.value),
  });

  return (
    <div className="mx-auto h-full max-w-2xl overflow-y-auto p-6">
      <h1 className="mb-6 text-xl font-semibold">设置 · 模型</h1>
      <div className="card flex flex-col gap-4">
        {view.missing.length > 0 ? (
          <p className="text-sm text-amber-600">模型配置不完整(缺少:{missingLabels(view.missing)})。</p>
        ) : (
          <p className="text-sm text-green-600">配置完整</p>
        )}

        <Row label="接口地址" changed={changed.includes("baseUrl")}
          hint="兼容 OpenAI 接口的服务填它的地址,如 https://example.com/v1">
          <input className="input w-full" placeholder="留空则使用 OpenAI 官方地址" {...bind("baseUrl")} />
        </Row>
        <Row label="API 密钥" changed={changed.includes("apiKey")} hint={keyReentryHint(form, view) ?? undefined}>
          <input className="input w-full" type="password" autoComplete="new-password" placeholder={keyPlaceholder(view)}
            {...bind("apiKey")} />
        </Row>
        <Row label="快档模型" changed={changed.includes("modelFast")} hint="用于读取和分析 JD 等简单任务">
          <input className="input w-full" {...bind("modelFast")} />
        </Row>
        <Row label="中档模型" changed={changed.includes("modelStandard")} hint="用于挑选亮点等中等任务">
          <input className="input w-full" {...bind("modelStandard")} />
        </Row>
        <Row label="强档模型" changed={changed.includes("modelStrong")} hint="用于写简历和修改简历">
          <input className="input w-full" {...bind("modelStrong")} />
        </Row>

        <div className="flex items-center gap-3">
          <button type="button" className="btn-primary" onClick={save} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </button>
          <button type="button" className="btn-secondary" onClick={test} disabled={testing || !testable}>
            {testing ? "测试中…" : "测试连接"}
          </button>
          {!testable && <span className="text-xs text-neutral-500">请先保存</span>}
        </div>

        {results.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm">
            {results.map((line) => (
              <li key={line.text} className={line.ok ? "text-green-600" : "text-red-600"}>{line.text}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Row({ label, hint, changed, children }: { label: string; hint?: string; changed: boolean; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[6rem_1fr] items-start gap-x-3 gap-y-1 text-sm">
      <span className="pt-2 text-neutral-600 dark:text-neutral-400">{label}</span>
      <span className="flex flex-col gap-1">
        {children}
        {(hint || changed) && (
          <span className="text-xs text-neutral-500">
            {changed && <span className="mr-2 text-amber-600">(已改动)</span>}
            {hint}
          </span>
        )}
      </span>
    </label>
  );
}
