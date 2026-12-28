"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import CodeMirror from "@uiw/react-codemirror";
import { cn } from "cn";
import { Code, Download, Inbox, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useConfirm, UNSAVED_CONFIRM } from "@/components/ConfirmDialog";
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

function titleFor(r: GeneratedResume) {
  if (r.company && r.targetRoleTag) return `${r.company}-${r.targetRoleTag}`;
  if (r.company || r.targetRoleTag) return r.company || r.targetRoleTag;
  return r.label;
}

/** The second line of a list row: which job the resume was written for. */
function targetFor(r: GeneratedResume) {
  if (r.company && r.targetRoleTag) return `${r.company} · ${r.targetRoleTag}`;
  return r.company || r.targetRoleTag || "没有对应职位";
}

function matchesQuery(r: GeneratedResume, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${titleFor(r)}\n${r.label}\n${r.company}\n${r.targetRoleTag}`.toLowerCase().includes(needle);
}

function reasonOf(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
const fullDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

export default function ResumesPage() {
  // null while the first load (or a retry) is in flight.
  const [resumes, setResumes] = useState<GeneratedResume[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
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

  const isEditDirty = editing && editedSource !== savedEditSnapshot;
  // The editor used to live in a modal; now that it is part of the page, the nav bar and the
  // browser's own "leave page?" prompt have to know about unsaved source edits too.
  useReportDirty(isEditDirty);

  const current = resumes?.find((r) => r.id === currentId) ?? null;
  const visible = resumes?.filter((r) => matchesQuery(r, query)) ?? [];

  async function load() {
    try {
      const list = await apiGet<GeneratedResume[]>("/api/resumes");
      setResumes(list);
      setLoadError(null);
      setCurrentId((id) => (id && list.some((r) => r.id === id) ? id : (list[0]?.id ?? null)));
    } catch (err) {
      setLoadError(reasonOf(err));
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
        title: "放弃对源码的修改？",
        description: "这次没保存的改动会丢失，简历回到上次保存的样子。",
        confirmLabel: "放弃修改",
        cancelLabel: "继续编辑",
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
        toast.error(`没保存上：${reasonOf(err)}`, { description: "你的修改还在，可以再试一次。" });
        return;
      }
      setResumes((list) => list?.map((r) => (r.id === updated.id ? updated : r)) ?? list);
      setSavedEditSnapshot(editedSource);
      // The source is saved at this point. The stored PDF is a second step that fails on its own
      // when the source does not compile, so it gets its own message instead of a false "not saved".
      try {
        const pdfBytes = await compileTypstPdf(editedSource);
        await apiPutBinary(`/api/resumes/${current.id}/pdf`, pdfBytes as BodyInit, "application/pdf");
        toast.success("已保存对源码的修改", { description: "下载的 PDF 也已更新。" });
      } catch (err) {
        toast.warning("源码已保存，但 PDF 没更新上", {
          description: `${reasonOf(err)}。改好后再保存一次，下载到的才是新版本。`,
        });
      }
    } finally {
      setSavingEdit(false);
    }
  }

  // Only used when no PDF was ever stored for this resume; otherwise the stored file is served.
  async function compileAndDownload(r: GeneratedResume) {
    const filename = `${sanitizeFilename(titleFor(r))}.pdf`;
    setDownloading(true);
    try {
      downloadPdfBytes(await compileTypstPdf(r.typstSource), filename);
      toast.success("PDF 已开始下载", { description: filename });
    } catch (err) {
      toast.error(`PDF 没生成出来：${reasonOf(err)}`, {
        description: "这份简历的源码编译不过，可以点「编辑源码」看看哪里出错。",
      });
    } finally {
      setDownloading(false);
    }
  }

  async function remove(r: GeneratedResume) {
    const title = titleFor(r);
    const ok = await confirm({
      title: `删除「${title}」？`,
      description: "删除后无法恢复。已经下载到电脑里的 PDF 不受影响。",
      confirmLabel: "删除简历",
      cancelLabel: "保留",
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiDelete(`/api/resumes/${r.id}`);
    } catch (err) {
      toast.error(`没删掉：${reasonOf(err)}`, { description: "这份简历还在，可以再试一次。" });
      return;
    }
    const index = resumes?.findIndex((item) => item.id === r.id) ?? -1;
    const rest = resumes?.filter((item) => item.id !== r.id) ?? [];
    setResumes(rest);
    setCurrentId(rest[Math.min(Math.max(index, 0), rest.length - 1)]?.id ?? null);
    setEditing(false);
    setPageCount(null);
    toast.success(`已删除「${title}」`);
  }

  if (loadError) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center" role="alert">
        <div className="font-display text-lg font-semibold">历史简历没读出来</div>
        <p className="mt-1 max-w-md text-sm break-words text-muted-foreground">{loadError}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          如果刚改过数据库设置，先到
          <Link href="/settings" className="mx-1 font-medium text-primary underline-offset-4 hover:underline">
            设置
          </Link>
          检查一下，再回来重试。
        </p>
        <Button variant="outline" className="mt-4" onClick={retryLoad}>
          重试
        </Button>
      </div>
    );
  }

  if (resumes === null) {
    return (
      <div className="grid h-full grid-cols-[minmax(18rem,22rem)_1fr]" aria-busy="true">
        <aside className="space-y-3 border-r p-4">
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
        <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <Inbox className="size-5" />
        </span>
        <div className="mt-4 font-display text-lg font-semibold">还没有简历</div>
        <p className="mt-1 text-sm text-muted-foreground">贴一份职位描述，一两分钟就能生成第一份。</p>
        <Button asChild className="mt-4">
          <Link href="/generate">去生成</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="grid h-full grid-cols-[minmax(18rem,22rem)_1fr]">
      <aside className="flex min-h-0 flex-col border-r">
        <div className="space-y-3 p-4">
          <h1 className="font-display text-lg font-semibold">历史简历</h1>
          <div className="relative">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="按名称、公司或岗位找"
              aria-label="搜索简历"
              className="pl-9"
            />
          </div>
        </div>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-4">
          {visible.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => select(item)}
                aria-current={item.id === currentId}
                className={cn(
                  "w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-accent",
                  item.id === currentId && "bg-accent",
                )}
              >
                <div className="truncate text-sm font-medium">{titleFor(item)}</div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="truncate">{targetFor(item)}</span>
                  <span className="ml-auto shrink-0">{shortDate.format(new Date(item.createdAt))}</span>
                </div>
              </button>
            </li>
          ))}
          {visible.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">
              没有名称、公司或岗位里带「{query.trim()}」的简历。
              <button
                type="button"
                onClick={() => setQuery("")}
                className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
              >
                清除搜索
              </button>
            </li>
          )}
        </ul>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-col bg-muted/50">
        {current ? (
          <>
            <div className="flex h-14 shrink-0 items-center gap-3 border-b bg-card/60 px-6">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{titleFor(current)}</div>
                <div className="truncate text-xs text-muted-foreground">
                  生成于 {fullDate.format(new Date(current.createdAt))}
                  {pageCount ? ` · ${pageCount} 页` : ""}
                </div>
              </div>
              {isEditDirty && <Badge variant="outline">未保存</Badge>}
              <div className="ml-auto flex shrink-0 gap-2">
                {editing ? (
                  <>
                    <Button variant="outline" onClick={discardEdit} disabled={savingEdit}>
                      放弃修改
                    </Button>
                    <Button onClick={saveEdit} disabled={savingEdit || !isEditDirty}>
                      {savingEdit ? "保存中…" : "保存"}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="outline" onClick={startEditing}>
                      <Code /> 编辑源码
                    </Button>
                    {current.pdfPath ? (
                      <Button asChild variant="outline">
                        <a
                          href={`/api/resumes/${current.id}/pdf`}
                          download={`${sanitizeFilename(titleFor(current))}.pdf`}
                        >
                          <Download /> 下载 PDF
                        </a>
                      </Button>
                    ) : (
                      <Button variant="outline" onClick={() => compileAndDownload(current)} disabled={downloading}>
                        <Download /> {downloading ? "生成中…" : "下载 PDF"}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="删除简历"
                      className="text-destructive hover:text-destructive"
                      onClick={() => remove(current)}
                    >
                      <Trash2 />
                    </Button>
                  </>
                )}
              </div>
            </div>
            <div className={cn("grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]", editing && "grid-cols-2")}>
              {editing && (
                <div className="min-h-0 min-w-0 overflow-hidden border-r bg-background" aria-label="Typst 源码">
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
            在左边选一份简历查看。
          </div>
        )}
      </section>
    </div>
  );
}
