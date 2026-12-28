"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { CircleCheck, CircleX, Database, HardDrive, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, apiGet, apiPost, apiPut } from "@/lib/apiClient";
import type { DatabaseSettingsView } from "@/lib/settings/databaseSettings";
import {
  canUseRemoteActions, copyResultLines, databaseChangedFields, databaseFormFromView, databaseTestLines,
  migrateResultLines, parseCopyResult, parseDatabaseSettingsView, parseDatabaseTestResult, parseMigrateResult, remoteActionsNote, tokenPlaceholder,
  tokenReentryHint, tursoUrlHint, type DatabaseForm, type ResultLine,
} from "@/lib/settings/databaseView";
import { databaseNotice, databaseSectionStatus, loadErrorText, saveErrorText, type SectionStatus } from "@/lib/settings/settingsView";
import { SettingsRow } from "./SettingsRow";

const DATABASE_PATH = "/api/settings/database";

type Action = "test" | "migrate" | "copy";

type Props = {
  onDirtyChange: (dirty: boolean) => void;
  /** The one-line status the settings list shows under this section; not called while loading. */
  onStatusChange?: (status: SectionStatus) => void;
};

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

/** The "数据存在哪" section of /settings; reports its unsaved state and its status line to the page. */
export function DatabaseSettingsCard({ onDirtyChange, onStatusChange }: Props) {
  const confirm = useConfirm();
  const [view, setView] = useState<DatabaseSettingsView | null>(null);
  const [form, setForm] = useState<DatabaseForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<Action | null>(null);
  const [results, setResults] = useState<ResultLine[]>([]);
  // Bumped when a save starts: an action that began before it reports on an old configuration.
  const saveCount = useRef(0);
  const tokenInput = useRef<HTMLInputElement>(null);

  const changed = view && form ? databaseChangedFields(form, view) : [];
  const dirty = changed.length > 0;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const status = loadError ? { attention: true, text: "读取失败" } : view ? databaseSectionStatus(view, dirty) : null;
  const statusText = status?.text ?? null;
  const statusAttention = status?.attention ?? false;
  useEffect(() => {
    if (statusText !== null) onStatusChange?.({ attention: statusAttention, text: statusText });
  }, [statusText, statusAttention, onStatusChange]);

  useEffect(() => {
    apiGet<unknown>(DATABASE_PATH)
      .then((data) => {
        const loaded = parseDatabaseSettingsView(data);
        setView(loaded);
        setForm(databaseFormFromView(loaded));
      })
      .catch((err: unknown) => setLoadError(loadErrorText(err)));
  }, []);

  const header = (
    <CardHeader>
      <CardTitle className="flex items-center gap-2">
        <Database className="size-4 text-primary" /> 数据存在哪
      </CardTitle>
      <CardDescription>默认存在本机的一个文件里；也可以改用 Turso 云数据库，方便多台电脑共用。</CardDescription>
    </CardHeader>
  );

  if (loadError) {
    return (
      <Card>
        {header}
        <CardContent>
          <Alert variant="destructive">
            <CircleX />
            <AlertTitle>没读到数据库设置</AlertTitle>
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
        <CardContent className="space-y-4" aria-busy="true">
          <div className="grid gap-3 sm:grid-cols-2">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </CardContent>
      </Card>
    );
  }

  const usable = canUseRemoteActions(form, view);
  const note = remoteActionsNote(form, view);
  const notice = databaseNotice(view);
  const busy = saving || running !== null;
  const urlError = tursoUrlHint(form);
  const tokenHint = tokenReentryHint(form, view);

  async function put(next: DatabaseForm, savedTitle: string, savedDescription: string) {
    saveCount.current += 1;
    setSaving(true);
    try {
      const saved = parseDatabaseSettingsView(await apiPut<unknown>(DATABASE_PATH, next));
      setView(saved);
      setForm(databaseFormFromView(saved));
      setResults([]);
      toast.success(savedTitle, { description: savedDescription });
    } catch (err) {
      toast.error(saveErrorText(err), { description: tokenHint ?? undefined });
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!form) return;
    if (urlError) {
      toast.error("没有保存：Turso 地址需要先改", { description: "输入框下面写了原因。" });
      return;
    }
    await put(
      form,
      "数据库设置已保存",
      form.tursoUrl.trim() === "" ? "现在使用本机文件。" : "现在使用 Turso。可以点「测试连接」确认能连上。",
    );
  }

  // Saving an empty URL is the documented way back to the local file; the server clears the token with it.
  async function switchToLocal() {
    const ok = await confirm({
      title: "切回本机文件？",
      description: "会清掉已保存的 Turso 地址和令牌，应用改为读写本机文件。Turso 上的数据不会被删除，之后可以再填回来。",
      confirmLabel: "切回本机文件",
      cancelLabel: "保持现状",
    });
    if (!ok) return;
    await put({ tursoUrl: "", authToken: "" }, "已切回本机文件", "本机文件里的数据原样还在。");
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
      if (saveCount.current === startedAt) setResults([{ ok: false, text: errorMessage(err, "操作没有完成：服务器没有响应。可以再试一次。") }]);
    } finally {
      setRunning(null);
    }
  }

  const spinner = <Loader2 className="animate-spin" />;

  return (
    <Card>
      {header}
      <CardContent className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <SourceTile icon={<HardDrive className="size-4" />} name="本机文件" detail={view.localUrl} active={view.active === "local"} />
          <SourceTile
            icon={<Database className="size-4" />}
            name="Turso"
            detail={view.tursoUrl || "还没有设置"}
            active={view.active === "turso"}
            unusable={view.active === "invalid"}
          />
        </div>

        {notice && (
          <Alert className="border-warning/40 bg-warning/10">
            <TriangleAlert className="text-warning" />
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription>
              {notice.description}
              <div className="mt-2 flex flex-wrap gap-2">
                {notice.kind === "token" && (
                  <Button type="button" size="sm" variant="outline" onClick={() => tokenInput.current?.focus()}>填写令牌</Button>
                )}
                <Button type="button" size="sm" variant="outline" onClick={switchToLocal} disabled={busy}>先切回本机文件</Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        <SettingsRow
          label="Turso 地址"
          changed={changed.includes("tursoUrl")}
          error={urlError ?? undefined}
          hint="留空则使用本机文件。形如 libsql://<数据库名>.turso.io"
        >
          <Input
            className="font-mono text-xs"
            placeholder="留空则使用本机文件"
            value={form.tursoUrl}
            disabled={saving}
            aria-invalid={urlError !== null}
            onChange={(e) => setForm({ ...form, tursoUrl: e.target.value })}
          />
        </SettingsRow>
        <SettingsRow
          label="访问令牌"
          changed={changed.includes("authToken")}
          hint={tokenHint ?? "保存后只显示末四位，不会再完整展示。"}
          hintTone={tokenHint ? "warning" : "muted"}
        >
          <Input
            ref={tokenInput}
            type="password"
            autoComplete="new-password"
            placeholder={tokenPlaceholder(view)}
            value={form.authToken}
            disabled={saving}
            onChange={(e) => setForm({ ...form, authToken: e.target.value })}
          />
        </SettingsRow>

        <div className="space-y-2 border-t pt-5">
          <div className="text-sm font-medium">Turso 数据库维护</div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => run("test")} disabled={busy || !usable}>
              {running === "test" && spinner} {running === "test" ? "测试中…" : "测试连接"}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => run("migrate")} disabled={busy || !usable}>
              {running === "migrate" && spinner} {running === "migrate" ? "应用中…" : "应用数据库结构"}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => run("copy")} disabled={busy || !usable}>
              {running === "copy" && spinner} {running === "copy" ? "复制中…" : "把本地数据复制到 Turso"}
            </Button>
            {note && <span className="text-xs text-muted-foreground">{note}</span>}
          </div>
          <p className="text-xs text-muted-foreground">复制只在 Turso 的所有表都为空时进行，不会覆盖已有数据，也不会改动本机文件。</p>
          <ul className="space-y-1 text-sm empty:hidden" aria-live="polite">
            {results.map((line) => (
              <li key={line.text} className={cn("flex items-start gap-1.5", line.ok ? "text-success" : "text-destructive")}>
                {line.ok ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : <CircleX className="mt-0.5 size-3.5 shrink-0" />}
                <span className="min-w-0 break-words">{line.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
      <CardFooter className="justify-end gap-3 border-t">
        <span className="text-sm text-muted-foreground">{dirty ? "有未保存的修改" : "所有修改已保存"}</span>
        <Button type="button" onClick={save} disabled={busy || !dirty}>
          {saving && spinner} {saving ? "保存中…" : "保存"}
        </Button>
      </CardFooter>
    </Card>
  );
}

/** One of the two places the data can live, marked when it is the one in use. */
function SourceTile({ icon, name, detail, active, unusable = false }: {
  icon: React.ReactNode; name: string; detail: string; active: boolean; unusable?: boolean;
}) {
  return (
    <div className={cn("rounded-lg border p-4", active && "border-primary/40 bg-accent/40", unusable && "border-warning/40")}>
      <div className="flex items-center gap-2 text-sm font-medium">
        {icon} {name}
        {active && <Badge className="ml-auto">当前使用</Badge>}
        {unusable && <Badge variant="outline" className="ml-auto border-warning/40 text-warning">地址不可用</Badge>}
      </div>
      <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={detail}>{detail}</p>
    </div>
  );
}
