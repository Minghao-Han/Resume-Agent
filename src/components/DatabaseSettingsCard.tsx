"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { CircleCheck, CircleX, Database, HardDrive, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { useT } from "@/components/I18nProvider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, apiPost, apiPut } from "@/lib/apiClient";
import type { DatabaseSettingsView } from "@/lib/settings/databaseSettings";
import {
  actionOutcomeLines, canUseRemoteActions, databaseChangedFields, databaseFormFromView, parseActionOutcome, parseDatabaseSettingsView,
  remoteActionsNote, tokenPlaceholder, tokenReentryHint, tursoUrlHint, type ActionOutcome, type DatabaseForm,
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

/** The database section of /settings; reports its unsaved state and its status line to the page. */
export function DatabaseSettingsCard({ onDirtyChange, onStatusChange }: Props) {
  const t = useT();
  const confirm = useConfirm();
  const [view, setView] = useState<DatabaseSettingsView | null>(null);
  const [form, setForm] = useState<DatabaseForm | null>(null);
  // What the load threw, kept as is so its text follows the interface language.
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<Action | null>(null);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  // Bumped when a save starts: an action that began before it reports on an old configuration.
  const saveCount = useRef(0);
  const tokenInput = useRef<HTMLInputElement>(null);

  const changed = view && form ? databaseChangedFields(form, view) : [];
  const dirty = changed.length > 0;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const status = loadError ? { attention: true, text: t("settings.status.failed") } : view ? databaseSectionStatus(t, view, dirty) : null;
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
      .catch((error: unknown) => setLoadError({ error }));
  }, []);

  const header = (
    <CardHeader>
      <CardTitle className="flex items-center gap-2">
        <Database className="size-4 text-primary" /> {t("settings.sections.database")}
      </CardTitle>
      <CardDescription>{t("settings.database.description")}</CardDescription>
    </CardHeader>
  );

  if (loadError) {
    return (
      <Card>
        {header}
        <CardContent>
          <Alert variant="destructive">
            <CircleX />
            <AlertTitle>{t("settings.database.loadFailedTitle")}</AlertTitle>
            <AlertDescription>{loadErrorText(t, loadError.error)}</AlertDescription>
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
  const note = remoteActionsNote(t, form, view);
  const notice = databaseNotice(t, view);
  const busy = saving || running !== null;
  const urlError = tursoUrlHint(t, form);
  const tokenHint = tokenReentryHint(t, form, view);
  const results = outcome ? actionOutcomeLines(t, outcome) : [];

  async function put(next: DatabaseForm, savedTitle: string, savedDescription: string) {
    saveCount.current += 1;
    setSaving(true);
    try {
      const saved = parseDatabaseSettingsView(await apiPut<unknown>(DATABASE_PATH, next));
      setView(saved);
      setForm(databaseFormFromView(saved));
      setOutcome(null);
      toast.success(savedTitle, { description: savedDescription });
    } catch (err) {
      toast.error(saveErrorText(t, err), { description: tokenHint ?? undefined });
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!form) return;
    if (urlError) {
      toast.error(t("settings.database.toast.invalidTitle"), { description: t("settings.database.toast.invalidDescription") });
      return;
    }
    await put(
      form,
      t("settings.database.toast.savedTitle"),
      form.tursoUrl.trim() === "" ? t("settings.database.toast.nowLocal") : t("settings.database.toast.nowTurso"),
    );
  }

  // Saving an empty URL is the documented way back to the local file; the server clears the token with it.
  async function switchToLocal() {
    const ok = await confirm({
      title: t("settings.database.switchConfirm.title"),
      description: t("settings.database.switchConfirm.description"),
      confirmLabel: t("settings.database.switchConfirm.confirm"),
      cancelLabel: t("settings.database.switchConfirm.cancel"),
    });
    if (!ok) return;
    await put({ tursoUrl: "", authToken: "" }, t("settings.database.toast.switchedTitle"), t("settings.database.toast.switchedDescription"));
  }

  async function run(action: Action) {
    const startedAt = saveCount.current;
    setRunning(action);
    try {
      const next = parseActionOutcome(action, await apiPost<unknown>(`${DATABASE_PATH}/${action}`, {}));
      if (saveCount.current === startedAt) setOutcome(next);
    } catch (error) {
      if (saveCount.current === startedAt) setOutcome({ action: "failed", error });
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
          <SourceTile icon={<HardDrive className="size-4" />} name={t("settings.database.source.local")} detail={view.localUrl} active={view.active === "local"} />
          <SourceTile
            icon={<Database className="size-4" />}
            name={t("settings.database.source.turso")}
            detail={view.tursoUrl || t("settings.database.source.notSet")}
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
                  <Button type="button" size="sm" variant="outline" onClick={() => tokenInput.current?.focus()}>{t("settings.database.notice.fillToken")}</Button>
                )}
                <Button type="button" size="sm" variant="outline" onClick={switchToLocal} disabled={busy}>{t("settings.database.notice.switchToLocal")}</Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        <SettingsRow
          label={t("settings.database.url.label")}
          changed={changed.includes("tursoUrl")}
          error={urlError ?? undefined}
          hint={t("settings.database.url.hint")}
        >
          <Input
            className="font-mono text-xs"
            placeholder={t("settings.database.url.placeholder")}
            value={form.tursoUrl}
            disabled={saving}
            aria-invalid={urlError !== null}
            onChange={(e) => setForm({ ...form, tursoUrl: e.target.value })}
          />
        </SettingsRow>
        <SettingsRow
          label={t("settings.database.token.label")}
          changed={changed.includes("authToken")}
          hint={tokenHint ?? t("settings.secret.hint")}
          hintTone={tokenHint ? "warning" : "muted"}
        >
          <Input
            ref={tokenInput}
            type="password"
            autoComplete="new-password"
            placeholder={tokenPlaceholder(t, view)}
            value={form.authToken}
            disabled={saving}
            onChange={(e) => setForm({ ...form, authToken: e.target.value })}
          />
        </SettingsRow>

        <div className="space-y-2 border-t pt-5">
          <div className="text-sm font-medium">{t("settings.database.maintenance.title")}</div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => run("test")} disabled={busy || !usable}>
              {running === "test" && spinner} {running === "test" ? t("settings.actions.testing") : t("settings.actions.testConnection")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => run("migrate")} disabled={busy || !usable}>
              {running === "migrate" && spinner} {running === "migrate" ? t("settings.database.maintenance.applying") : t("settings.database.maintenance.applySchema")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => run("copy")} disabled={busy || !usable}>
              {running === "copy" && spinner} {running === "copy" ? t("settings.database.maintenance.copying") : t("settings.database.maintenance.copy")}
            </Button>
            {note && <span className="text-xs text-muted-foreground">{note}</span>}
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.database.maintenance.copyNote")}</p>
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
        <span className="text-sm text-muted-foreground">{dirty ? t("settings.status.unsaved") : t("settings.status.allSaved")}</span>
        <Button type="button" onClick={save} disabled={busy || !dirty}>
          {saving && spinner} {saving ? t("settings.actions.saving") : t("settings.actions.save")}
        </Button>
      </CardFooter>
    </Card>
  );
}

/** One of the two places the data can live, marked when it is the one in use. */
function SourceTile({ icon, name, detail, active, unusable = false }: {
  icon: React.ReactNode; name: string; detail: string; active: boolean; unusable?: boolean;
}) {
  const t = useT();
  return (
    <div className={cn("rounded-lg border p-4", active && "border-primary/40 bg-accent/40", unusable && "border-warning/40")}>
      <div className="flex items-center gap-2 text-sm font-medium">
        {icon} {name}
        {active && <Badge className="ml-auto">{t("settings.database.source.active")}</Badge>}
        {unusable && <Badge variant="outline" className="ml-auto border-warning/40 text-warning">{t("settings.database.source.unusable")}</Badge>}
      </div>
      <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={detail}>{detail}</p>
    </div>
  );
}
