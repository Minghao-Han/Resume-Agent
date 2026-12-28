"use client";

import { useEffect, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { CircleCheck, CircleX, Plus, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useConfirm, UNSAVED_CONFIRM } from "@/components/ConfirmDialog";
import { caughtErrorInfo, caughtErrorText, useT } from "@/components/I18nProvider";
import { TypstPreview, type TypstCompileInfo } from "@/components/TypstPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { DEFAULT_TYPST_TEMPLATE } from "@/lib/defaultTemplate";
import { useIsDarkMode } from "@/lib/useIsDarkMode";
import { typstLanguage } from "@/lib/typstLanguage";
import { apiGet, apiPost, apiPut, apiDelete } from "@/lib/apiClient";
import { errorText, type ErrorInfo } from "@/lib/errors";
import { useReportDirty } from "@/lib/unsavedChanges";

type TemplateSummary = { id: string; name: string; isDefault: boolean; updatedAt: string };
type Template = TemplateSummary & { typstSource: string };

export default function TemplatesPage() {
  const t = useT();
  // The name a new template starts with, in the interface language. Once typed over or saved it is the user's own.
  const newName = t("templates.newName");
  // null while the list is loading (or being retried).
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [listError, setListError] = useState<ErrorInfo | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState(newName);
  const [source, setSource] = useState(DEFAULT_TYPST_TEMPLATE);
  const [saving, setSaving] = useState(false);
  const [compileInfo, setCompileInfo] = useState<TypstCompileInfo>({ pageCount: 0, error: null });
  const [savedSnapshot, setSavedSnapshot] = useState({ name: newName, source: DEFAULT_TYPST_TEMPLATE });
  const isDark = useIsDarkMode();
  const confirm = useConfirm();

  const isDirty = name !== savedSnapshot.name || source !== savedSnapshot.source;
  useReportDirty(isDirty);

  const isNew = selectedId === null;
  const selected = templates?.find((item) => item.id === selectedId) ?? null;

  async function refreshList() {
    const data = await apiGet<TemplateSummary[]>("/api/templates");
    setTemplates(data);
    setListError(null);
    return data;
  }

  async function loadInitial() {
    try {
      const list = await refreshList();
      const first = list.find((item) => item.isDefault) ?? list[0];
      if (first) await loadTemplate(first.id);
    } catch (err) {
      setListError(caughtErrorInfo(err));
    }
  }

  useEffect(() => {
    loadInitial();
    // Runs once on mount; loadInitial is recreated every render and must not retrigger the load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function retryList() {
    setListError(null);
    setTemplates(null);
    loadInitial();
  }

  async function confirmDiscardIfDirty() {
    return !isDirty || (await confirm(UNSAVED_CONFIRM));
  }

  async function loadTemplate(id: string) {
    const data = await apiGet<Template>(`/api/templates/${id}`);
    setSelectedId(data.id);
    setName(data.name);
    setSource(data.typstSource);
    setSavedSnapshot({ name: data.name, source: data.typstSource });
  }

  function startNew() {
    setSelectedId(null);
    setName(newName);
    setSource(DEFAULT_TYPST_TEMPLATE);
    setSavedSnapshot({ name: newName, source: DEFAULT_TYPST_TEMPLATE });
  }

  async function switchTo(id: string) {
    if (id === selectedId) return;
    if (!(await confirmDiscardIfDirty())) return;
    try {
      await loadTemplate(id);
    } catch (err) {
      toast.error(t("templates.toast.openFailed", { reason: caughtErrorText(t, err) }), { description: t("templates.toast.openFailedHint") });
    }
  }

  async function save() {
    const trimmed = name.trim();
    if (trimmed === "") {
      toast.error(t("templates.toast.nameMissing"), { description: t("templates.toast.nameMissingHint") });
      return;
    }
    setSaving(true);
    try {
      if (selectedId) {
        await apiPut<Template>(`/api/templates/${selectedId}`, { name: trimmed, typstSource: source });
      } else {
        const created = await apiPost<Template>("/api/templates", { name: trimmed, typstSource: source });
        setSelectedId(created.id);
      }
      setName(trimmed);
      setSavedSnapshot({ name: trimmed, source });
      toast.success(t("templates.toast.saved", { name: trimmed }), {
        description: compileInfo.error ? t("templates.toast.savedBrokenHint") : t("templates.toast.savedHint"),
      });
    } catch (err) {
      toast.error(t("templates.toast.saveFailed", { reason: caughtErrorText(t, err) }), { description: t("templates.toast.saveFailedHint") });
      return;
    } finally {
      setSaving(false);
    }
    // The save itself went through; a failed list refresh only leaves the dropdown stale.
    refreshList().catch(() => {});
  }

  async function makeDefault() {
    if (!selectedId) return;
    try {
      // The update endpoint needs name and source alongside the flag. Send the last saved ones,
      // so marking a template as default never saves edits the user has not chosen to save.
      await apiPut<Template>(`/api/templates/${selectedId}`, {
        name: savedSnapshot.name,
        typstSource: savedSnapshot.source,
        isDefault: true,
      });
      toast.success(t("templates.toast.madeDefault", { name: savedSnapshot.name }), { description: t("templates.toast.madeDefaultHint") });
    } catch (err) {
      toast.error(t("templates.toast.makeDefaultFailed", { reason: caughtErrorText(t, err) }), { description: t("templates.toast.makeDefaultFailedHint") });
      return;
    }
    refreshList().catch(() => {});
  }

  async function remove() {
    if (!selectedId) return;
    const removedName = savedSnapshot.name;
    const ok = await confirm({
      title: t("templates.deleteConfirm.title", { name: removedName }),
      description: t("templates.deleteConfirm.description"),
      confirmLabel: t("templates.deleteConfirm.confirm"),
      cancelLabel: t("templates.deleteConfirm.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiDelete(`/api/templates/${selectedId}`);
    } catch (err) {
      toast.error(t("templates.toast.deleteFailed", { reason: caughtErrorText(t, err) }), { description: t("templates.toast.deleteFailedHint") });
      return;
    }
    startNew();
    toast.success(t("templates.toast.deleted", { name: removedName }));
    refreshList().catch(() => {});
  }

  const pageBadge = compileInfo.error ? (
    <Badge variant="outline" className="ml-2 border-destructive/50 text-destructive">
      <CircleX /> {t("templates.badge.compileFailed")}
    </Badge>
  ) : compileInfo.pageCount > 0 ? (
    <Badge variant="outline" className="ml-2 border-success/50 text-success">
      <CircleCheck /> {t("templates.badge.pages", { count: compileInfo.pageCount })}
    </Badge>
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b bg-card/60 px-6 py-2">
        <h1 className="font-display text-lg font-semibold">{t("templates.title")}</h1>
        {templates === null && !listError ? (
          <Skeleton className="h-9 w-44" />
        ) : (
          <Select value={selectedId ?? ""} onValueChange={switchTo} disabled={!templates || templates.length === 0}>
            <SelectTrigger className="w-44" aria-label={t("templates.select.label")}>
              <SelectValue placeholder={t("templates.select.placeholder")} />
            </SelectTrigger>
            <SelectContent>
              {(templates ?? []).map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.isDefault ? t("templates.select.defaultOption", { name: item.name }) : item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button
          variant="outline"
          onClick={async () => {
            if (await confirmDiscardIfDirty()) startNew();
          }}
        >
          <Plus /> {t("templates.actions.create")}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label={t("templates.name.label")}
            placeholder={t("templates.name.placeholder")}
            className="w-40"
          />
          {selected && !selected.isDefault && (
            <Button variant="ghost" onClick={makeDefault}>
              <Star /> {t("templates.actions.makeDefault")}
            </Button>
          )}
          {!isNew && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("templates.actions.delete")}
              className="text-destructive hover:text-destructive"
              onClick={remove}
            >
              <Trash2 />
            </Button>
          )}
          {/* A brand-new template can be saved as it is: the starting point is already a usable template. */}
          <Button onClick={save} disabled={saving || (!isNew && !isDirty)}>
            {saving ? t("templates.actions.saving") : isNew ? t("templates.actions.saveAsNew") : t("templates.actions.save")}
          </Button>
        </div>
      </div>

      {listError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-destructive/40 bg-destructive/5 px-6 py-2 text-sm"
        >
          <div className="min-w-0">
            <span className="font-medium text-destructive">{t("templates.listFailed.title")}</span>{" "}
            <span className="break-words text-muted-foreground">{errorText(t, listError)}</span>{" "}
            <span className="text-muted-foreground">{t("templates.listFailed.hint")}</span>
          </div>
          <Button variant="outline" size="sm" className="ml-auto" onClick={retryList}>
            {t("templates.listFailed.retry")}
          </Button>
        </div>
      )}

      {templates?.length === 0 && (
        <p className="shrink-0 border-b px-6 py-2 text-sm text-muted-foreground">
          {t("templates.emptyHint")}
        </p>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-[minmax(0,1fr)]">
        <div className="flex min-h-0 min-w-0 flex-col border-r">
          <div className="min-h-0 flex-1 overflow-hidden" aria-label={t("templates.sourceLabel")}>
            <CodeMirror
              value={source}
              height="100%"
              theme={isDark ? "dark" : "light"}
              extensions={[typstLanguage]}
              onChange={(value) => setSource(value)}
              style={{ height: "100%", fontSize: 13 }}
            />
          </div>
          <div className="flex shrink-0 items-center gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
            <span>{t("templates.previewHint")}</span>
            <span className="ml-auto" aria-live="polite">
              {isDirty ? t("templates.status.dirty") : isNew ? t("templates.status.unsavedNew") : t("templates.status.saved")}
            </span>
          </div>
        </div>
        <TypstPreview
          source={source}
          className="min-h-0 min-w-0"
          centered
          onCompiled={setCompileInfo}
          toolbarEnd={pageBadge}
        />
      </div>
    </div>
  );
}
