"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { ApiError, apiGet, apiPost, apiPut } from "@/lib/apiClient";
import type { DatabaseSettingsView } from "@/lib/settings/databaseSettings";
import {
  activeDatabaseText, canUseRemoteActions, copyResultLines, databaseChangedFields, databaseFormFromView, databaseTestLines,
  migrateResultLines, parseCopyResult, parseDatabaseSettingsView, parseDatabaseTestResult, parseMigrateResult, remoteActionsNote, tokenPlaceholder,
  tokenReentryHint, tursoUrlHint, type DatabaseForm, type ResultLine,
} from "@/lib/settings/databaseView";
import { loadErrorText } from "@/lib/settings/settingsView";
import { SettingsRow } from "./SettingsRow";

const DATABASE_PATH = "/api/settings/database";

type Action = "test" | "migrate" | "copy";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

/** The "数据库" section of /settings; reports its unsaved state to the page. */
export function DatabaseSettingsCard({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [view, setView] = useState<DatabaseSettingsView | null>(null);
  const [form, setForm] = useState<DatabaseForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<Action | null>(null);
  const [results, setResults] = useState<ResultLine[]>([]);
  // Bumped when a save starts: an action that began before it reports on an old configuration.
  const saveCount = useRef(0);

  const changed = view && form ? databaseChangedFields(form, view) : [];
  const dirty = changed.length > 0;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  useEffect(() => {
    apiGet<unknown>(DATABASE_PATH)
      .then((data) => {
        const loaded = parseDatabaseSettingsView(data);
        setView(loaded);
        setForm(databaseFormFromView(loaded));
      })
      .catch((err: unknown) => setLoadError(loadErrorText(err)));
  }, []);

  if (loadError) return <div className="card text-sm text-red-600">{loadError}</div>;
  if (!view || !form) return <div className="card text-sm text-neutral-500">加载中…</div>;

  const usable = canUseRemoteActions(form, view);
  const note = remoteActionsNote(form, view);
  const active = activeDatabaseText(view);
  const busy = saving || running !== null;

  async function save() {
    if (!form) return;
    saveCount.current += 1;
    setSaving(true);
    try {
      const saved = parseDatabaseSettingsView(await apiPut<unknown>(DATABASE_PATH, form));
      setView(saved);
      setForm(databaseFormFromView(saved));
      setResults([]);
      toast("已保存");
    } catch (err) {
      toast(errorMessage(err, "保存失败,请重试"));
    } finally {
      setSaving(false);
    }
  }

  async function run(action: Action) {
    const startedAt = saveCount.current;
    setRunning(action);
    try {
      const data = await apiPost<unknown>(`${DATABASE_PATH}/${action}`, {});
      const lines = action === "test" ? databaseTestLines(parseDatabaseTestResult(data))
        : action === "migrate" ? migrateResultLines(parseMigrateResult(data))
          : copyResultLines(parseCopyResult(data));
      if (saveCount.current === startedAt) setResults(lines);
    } catch (err) {
      if (saveCount.current === startedAt) setResults([{ ok: false, text: errorMessage(err, "操作失败,请重试") }]);
    } finally {
      setRunning(null);
    }
  }

  const urlHint = tursoUrlHint(form);

  return (
    <div className="card flex flex-col gap-4">
      <p className={`text-sm ${active.tone === "ok" ? "text-green-600" : "text-amber-600"}`}>{active.text}</p>

      <SettingsRow label="Turso 地址" changed={changed.includes("tursoUrl")}
        hint={urlHint ?? "留空则使用本地数据库文件;如 libsql://<数据库名>.turso.io"}>
        <input className="input w-full" placeholder="留空则使用本地文件" value={form.tursoUrl} disabled={saving}
          onChange={(e) => setForm({ ...form, tursoUrl: e.target.value })} />
      </SettingsRow>
      <SettingsRow label="令牌" changed={changed.includes("authToken")} hint={tokenReentryHint(form, view) ?? undefined}>
        <input className="input w-full" type="password" autoComplete="new-password" placeholder={tokenPlaceholder(view)}
          value={form.authToken} disabled={saving} onChange={(e) => setForm({ ...form, authToken: e.target.value })} />
      </SettingsRow>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" onClick={save} disabled={busy}>
          {saving ? "保存中…" : "保存"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => run("test")} disabled={busy || !usable}>
          {running === "test" ? "测试中…" : "测试连接"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => run("migrate")} disabled={busy || !usable}>
          {running === "migrate" ? "应用中…" : "应用数据库结构"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => run("copy")} disabled={busy || !usable}>
          {running === "copy" ? "复制中…" : "把本地数据复制到 Turso"}
        </button>
        {note && <span className="text-xs text-neutral-500">{note}</span>}
      </div>
      <p className="text-xs text-neutral-500">复制只在 Turso 的所有表都为空时进行,不会覆盖已有数据,也不会改动本地文件。</p>

      {results.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {results.map((line) => (
            <li key={line.text} className={line.ok ? "text-green-600" : "text-red-600"}>{line.text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
