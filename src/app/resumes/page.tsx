"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import CodeMirror from "@uiw/react-codemirror";
import { cn } from "cn";
import { Code, Download, FileText, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useConfirm, UNSAVED_CONFIRM } from "@/components/ConfirmDialog";
import { caughtErrorInfo, caughtErrorText, useT } from "@/components/I18nProvider";
import { TypstPreview } from "@/components/TypstPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { typstLanguage } from "@/lib/typstLanguage";
import { useIsDarkMode } from "@/lib/useIsDarkMode";
import { compileTypstPdf, downloadPdfBytes } from "@/lib/typstClient";
import { sanitizeFilename } from "@/lib/sanitizeFilename";
import { apiGet, apiDelete, apiPut, apiPutBinary } from "@/lib/apiClient";
import { errorDetail, errorText, type ErrorInfo } from "@/lib/errors";
import { generatedLine, matchesResumeQuery, resumeDateFormat, resumeTarget, resumeTitle } from "@/lib/resumesView";
import { useReportDirty } from "@/lib/unsavedChanges";

type GeneratedResume = {
  id: string;
  label: string;
  jdSource: string;
  jdIsUrl: boolean;
  company: string;
  targetRoleTag: string;
  typstSource: string;
  pdfPath: string | null;
  createdAt: string;
};

export default function ResumesPage() {
  // null while the first load (or a retry) is in flight.
  const [resumes, setResumes] = useState<GeneratedResume[] | null>(null);
  const [loadError, setLoadError] = useState<ErrorInfo | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [editedSource, setEditedSource] = useState("");
  const [savedEditSnapshot, setSavedEditSnapshot] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const isDark = useIsDarkMode();
  const confirm = useConfirm();
  const t = useT();
  const dates = resumeDateFormat(t.locale);

  const isEditDirty = editing && editedSource !== savedEditSnapshot;
  // The editor used to live in a modal; now that it is part of the page, the nav bar and the
  // browser's own "leave page?" prompt have to know about unsaved source edits too.
  useReportDirty(isEditDirty);

  const current = resumes?.find((r) => r.id === currentId) ?? null;
  const visible = resumes?.filter((r) => matchesResumeQuery(r, query)) ?? [];

  async function load() {
    try {
      const list = await apiGet<GeneratedResume[]>("/api/resumes");
      setResumes(list);
      setLoadError(null);
      setCurrentId((id) => (id && list.some((r) => r.id === id) ? id : (list[0]?.id ?? null)));
    } catch (err) {
      setLoadError(caughtErrorInfo(err));
    }
  }

  useEffect(() => {
    load();
  }, []);

  function retryLoad() {
    setLoadError(null);
    setResumes(null);
    load();
  }

  async function select(r: GeneratedResume) {
    if (r.id === currentId || savingEdit) return;
    if (isEditDirty && !(await confirm(UNSAVED_CONFIRM))) return;
    setCurrentId(r.id);
    setEditing(false);
    setPageCount(null);
  }

  function startEditing() {
    if (!current) return;
    setEditedSource(current.typstSource);
    setSavedEditSnapshot(current.typstSource);
    setEditing(true);
  }

  async function discardEdit() {
    if (
      isEditDirty &&
      !(await confirm({
        title: t("resumes.discardConfirm.title"),
        description: t("resumes.discardConfirm.description"),
        confirmLabel: t("resumes.discardConfirm.confirm"),
        cancelLabel: t("resumes.discardConfirm.cancel"),
      }))
    ) {
      return;
    }
    setEditing(false);
  }

  async function saveEdit() {
    if (!current) return;
    setSavingEdit(true);
    try {
      let updated: GeneratedResume;
      try {
        updated = await apiPut<GeneratedResume>(`/api/resumes/${current.id}`, { typstSource: editedSource });
      } catch (err) {
        toast.error(t("resumes.toast.saveFailed", { reason: caughtErrorText(t, err) }), { description: t("resumes.toast.saveFailedHint") });
        return;
      }
      setResumes((list) => list?.map((r) => (r.id === updated.id ? updated : r)) ?? list);
      setSavedEditSnapshot(editedSource);
      // The source is saved at this point. The stored PDF is a second step that fails on its own
      // when the source does not compile, so it gets its own message instead of a false "not saved".
      let pdfBytes: Awaited<ReturnType<typeof compileTypstPdf>>;
      try {
        pdfBytes = await compileTypstPdf(editedSource);
      } catch (err) {
        // The reason is the Typst compiler's own message: shown as it is, in no particular language.
        toast.warning(t("resumes.toast.pdfNotUpdated"), {
          description: t("resumes.toast.pdfCompileFailedHint", { reason: errorDetail(err) }),
        });
        return;
      }
      try {
        await apiPutBinary(`/api/resumes/${current.id}/pdf`, pdfBytes as BodyInit, "application/pdf");
        toast.success(t("resumes.toast.saved"), { description: t("resumes.toast.savedHint") });
      } catch (err) {
        toast.warning(t("resumes.toast.pdfNotUpdated"), {
          description: t("resumes.toast.pdfUploadFailedHint", { reason: caughtErrorText(t, err) }),
        });
      }
    } finally {
      setSavingEdit(false);
    }
  }

  // Only used when no PDF was ever stored for this resume; otherwise the stored file is served.
  async function compileAndDownload(r: GeneratedResume) {
    const filename = `${sanitizeFilename(resumeTitle(r))}.pdf`;
    setDownloading(true);
    try {
      downloadPdfBytes(await compileTypstPdf(r.typstSource), filename);
      toast.success(t("resumes.toast.downloadStarted"), { description: filename });
    } catch (err) {
      // Nothing here calls the server: a failure is the Typst compiler's own message, shown as it is.
      toast.error(t("resumes.toast.pdfFailed", { reason: errorDetail(err) }), {
        description: t("resumes.toast.pdfFailedHint"),
      });
    } finally {
      setDownloading(false);
    }
  }

  async function remove(r: GeneratedResume) {
    const title = resumeTitle(r);
    const ok = await confirm({
      title: t("resumes.deleteConfirm.title", { title }),
      description: t("resumes.deleteConfirm.description"),
      confirmLabel: t("resumes.deleteConfirm.confirm"),
      cancelLabel: t("resumes.deleteConfirm.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiDelete(`/api/resumes/${r.id}`);
    } catch (err) {
      toast.error(t("resumes.toast.deleteFailed", { reason: caughtErrorText(t, err) }), { description: t("resumes.toast.deleteFailedHint") });
      return;
    }
    const index = resumes?.findIndex((item) => item.id === r.id) ?? -1;
    const rest = resumes?.filter((item) => item.id !== r.id) ?? [];
    setResumes(rest);
    setCurrentId(rest[Math.min(Math.max(index, 0), rest.length - 1)]?.id ?? null);
    setEditing(false);
    setPageCount(null);
    toast.success(t("resumes.toast.deleted", { title }));
  }

  if (loadError) {
    // The hint is one sentence with a link in the middle: the message marks the link's place with {settings}.
    const [beforeLink, afterLink = ""] = t("resumes.loadFailed.hint", { settings: "\n" }).split("\n");
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center" role="alert">
        <div className="font-display text-2xl font-semibold">{t("resumes.loadFailed.title")}</div>
        <p className="mt-1 max-w-md text-sm break-words text-muted-foreground">{errorText(t, loadError)}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {beforeLink}
          <Link href="/settings" className="font-medium text-primary underline-offset-4 hover:underline">
            {t("nav.settings")}
          </Link>
          {afterLink}
        </p>
        <Button variant="outline" className="mt-4" onClick={retryLoad}>
          {t("resumes.loadFailed.retry")}
        </Button>
      </div>
    );
  }

  if (resumes === null) {
    return (
      <div className="grid h-full min-h-0 grid-rows-[minmax(9rem,30%)_minmax(0,1fr)] lg:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)] lg:grid-rows-1" aria-busy="true">
        <aside className="space-y-3 overflow-hidden border-b p-4 lg:border-r lg:border-b-0">
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-9 w-full" />
          {[0, 1, 2, 3].map((row) => (
            <Skeleton key={row} className="h-14 w-full" />
          ))}
        </aside>
        <section className="flex items-start justify-center bg-muted/50 p-8">
          <Skeleton className="aspect-[210/297] w-full max-w-xl" />
        </section>
      </div>
    );
  }

  if (resumes.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center text-center">
        <FileText className="mb-2 size-14 text-muted-foreground" strokeWidth={1} aria-hidden />
        <div className="mt-4 font-display text-2xl font-semibold">{t("resumes.empty.title")}</div>
        <Button asChild className="mt-4">
          <Link href="/generate">{t("resumes.empty.action")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="grid h-full min-h-0 grid-rows-[minmax(9rem,30%)_minmax(0,1fr)] lg:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)] lg:grid-rows-1">
      <aside className="flex min-h-0 flex-col border-b lg:border-r lg:border-b-0">
        <div className="space-y-3 px-4 py-3 lg:py-5">
          <h1 className="font-display text-2xl font-semibold">{t("resumes.title")}</h1>
          <div className="relative">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("resumes.search.placeholder")}
              aria-label={t("resumes.search.label")}
              className="pl-9"
            />
          </div>
        </div>
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto px-3 pb-4">
          {visible.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => select(item)}
                aria-current={item.id === currentId}
                className={cn(
                  "w-full border-l-2 border-transparent px-3 py-3 text-left transition-colors hover:bg-accent",
                  item.id === currentId && "border-primary bg-accent",
                )}
              >
                <div className="truncate text-sm font-medium">{resumeTitle(item)}</div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="truncate">{resumeTarget(item, t)}</span>
                  <span className="ml-auto shrink-0">{dates.short(item.createdAt)}</span>
                </div>
              </button>
            </li>
          ))}
          {visible.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">
              {t("resumes.search.noMatch", { query: query.trim() })}
              <button
                type="button"
                onClick={() => setQuery("")}
                className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
              >
                {t("resumes.search.clear")}
              </button>
            </li>
          )}
        </ul>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-col bg-muted/50">
        {current ? (
          <>
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-background px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{resumeTitle(current)}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {generatedLine(t, current.createdAt, pageCount)}
                </div>
              </div>
              {isEditDirty && <Badge variant="outline">{t("resumes.header.unsaved")}</Badge>}
              <div className="ml-auto flex flex-wrap gap-1">
                {editing ? (
                  <>
                    <Button variant="outline" onClick={discardEdit} disabled={savingEdit}>
                      {t("resumes.actions.discard")}
                    </Button>
                    <Button onClick={saveEdit} disabled={savingEdit || !isEditDirty}>
                      {savingEdit ? t("resumes.actions.saving") : t("resumes.actions.save")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="ghost" onClick={startEditing}>
                      <Code /> {t("resumes.actions.editSource")}
                    </Button>
                    {current.pdfPath ? (
                      <Button asChild>
                        <a
                          href={`/api/resumes/${current.id}/pdf`}
                          download={`${sanitizeFilename(resumeTitle(current))}.pdf`}
                        >
                          <Download /> {t("resumes.actions.downloadPdf")}
                        </a>
                      </Button>
                    ) : (
                      <Button onClick={() => compileAndDownload(current)} disabled={downloading}>
                        <Download /> {downloading ? t("resumes.actions.generatingPdf") : t("resumes.actions.downloadPdf")}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("resumes.actions.delete")}
                      className="text-destructive hover:text-destructive"
                      onClick={() => remove(current)}
                    >
                      <Trash2 />
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className={cn("grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]", editing && "max-lg:grid-rows-2 lg:grid-cols-2")}>
              {editing && (
                <div className="min-h-0 min-w-0 overflow-hidden border-r bg-background" aria-label={t("resumes.sourceLabel")}>
                  <CodeMirror
                    value={editedSource}
                    height="100%"
                    theme={isDark ? "dark" : "light"}
                    extensions={[typstLanguage]}
                    onChange={(value) => setEditedSource(value)}
                    style={{ height: "100%", fontSize: 13 }}
                  />
                </div>
              )}
              <TypstPreview
                // A fresh preview per resume, so the previous resume's page is never shown under a new title.
                key={current.id}
                source={editing ? editedSource : current.typstSource}
                className="min-h-0 min-w-0"
                centered
                onCompiled={(info) => setPageCount(info.error ? null : info.pageCount)}
              />
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            {t("resumes.selectHint")}
          </div>
        )}
      </section>
    </div>
  );
}
