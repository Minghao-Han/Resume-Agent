"use client";

import { useEffect, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { CircleCheck, CircleX, Plus, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useConfirm, UNSAVED_CONFIRM } from "@/components/ConfirmDialog";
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
import { useReportDirty } from "@/lib/unsavedChanges";

type TemplateSummary = { id: string; name: string; isDefault: boolean; updatedAt: string };
type Template = TemplateSummary & { typstSource: string };

const NEW_NAME = "新模板";

function reasonOf(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

export default function TemplatesPage() {
  // null while the list is loading (or being retried).
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState(NEW_NAME);
  const [source, setSource] = useState(DEFAULT_TYPST_TEMPLATE);
  const [saving, setSaving] = useState(false);
  const [compileInfo, setCompileInfo] = useState<TypstCompileInfo>({ pageCount: 0, error: null });
  const [savedSnapshot, setSavedSnapshot] = useState({ name: NEW_NAME, source: DEFAULT_TYPST_TEMPLATE });
  const isDark = useIsDarkMode();
  const confirm = useConfirm();

  const isDirty = name !== savedSnapshot.name || source !== savedSnapshot.source;
  useReportDirty(isDirty);

  const isNew = selectedId === null;
  const selected = templates?.find((t) => t.id === selectedId) ?? null;

  async function refreshList() {
    const data = await apiGet<TemplateSummary[]>("/api/templates");
    setTemplates(data);
    setListError(null);
    return data;
  }

  async function loadInitial() {
    try {
      const list = await refreshList();
      const first = list.find((t) => t.isDefault) ?? list[0];
      if (first) await loadTemplate(first.id);
    } catch (err) {
      setListError(reasonOf(err));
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
    setName(NEW_NAME);
    setSource(DEFAULT_TYPST_TEMPLATE);
    setSavedSnapshot({ name: NEW_NAME, source: DEFAULT_TYPST_TEMPLATE });
  }

  async function switchTo(id: string) {
    if (id === selectedId) return;
    if (!(await confirmDiscardIfDirty())) return;
    try {
      await loadTemplate(id);
    } catch (err) {
      toast.error(`这个模板没打开：${reasonOf(err)}`, { description: "还停在原来的模板上，可以再选一次。" });
    }
  }

  async function save() {
    const trimmed = name.trim();
    if (trimmed === "") {
      toast.error("还没有给模板起名字", { description: "在名称框里填一个，再保存。" });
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
      toast.success(`已保存模板「${trimmed}」`, {
        description: compileInfo.error ? "注意：它现在编译不过，用它生成简历会失败。" : "下次生成简历时可以选它。",
      });
    } catch (err) {
      toast.error(`没保存上：${reasonOf(err)}`, { description: "你的修改还在，可以再试一次。" });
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
      toast.success(`「${savedSnapshot.name}」已设为默认模板`, { description: "生成简历时会先选中它。" });
    } catch (err) {
      toast.error(`没设成默认：${reasonOf(err)}`, { description: "默认模板没有变，可以再试一次。" });
      return;
    }
    refreshList().catch(() => {});
  }

  async function remove() {
    if (!selectedId) return;
    const removedName = savedSnapshot.name;
    const ok = await confirm({
      title: `删除模板「${removedName}」？`,
      description: "删除后无法恢复。用它生成过的简历不受影响，只是以后不能再选这个模板。",
      confirmLabel: "删除模板",
      cancelLabel: "保留",
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiDelete(`/api/templates/${selectedId}`);
    } catch (err) {
      toast.error(`没删掉：${reasonOf(err)}`, { description: "这个模板还在，可以再试一次。" });
      return;
    }
    startNew();
    toast.success(`已删除模板「${removedName}」`);
    refreshList().catch(() => {});
  }

  const pageBadge = compileInfo.error ? (
    <Badge variant="outline" className="ml-2 border-destructive/50 text-destructive">
      <CircleX /> 编译不过
    </Badge>
  ) : compileInfo.pageCount > 0 ? (
    <Badge variant="outline" className="ml-2 border-success/50 text-success">
      <CircleCheck /> {compileInfo.pageCount} 页
    </Badge>
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b bg-card/60 px-6 py-2">
        <h1 className="font-display text-lg font-semibold">模板</h1>
        {templates === null && !listError ? (
          <Skeleton className="h-9 w-44" />
        ) : (
          <Select value={selectedId ?? ""} onValueChange={switchTo} disabled={!templates || templates.length === 0}>
            <SelectTrigger className="w-44" aria-label="选择模板">
              <SelectValue placeholder="新模板（未保存）" />
            </SelectTrigger>
            <SelectContent>
              {(templates ?? []).map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                  {t.isDefault ? "（默认）" : ""}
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
          <Plus /> 新建
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="模板名称"
            placeholder="模板名称"
            className="w-40"
          />
          {selected && !selected.isDefault && (
            <Button variant="ghost" onClick={makeDefault}>
              <Star /> 设为默认
            </Button>
          )}
          {!isNew && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="删除模板"
              className="text-destructive hover:text-destructive"
              onClick={remove}
            >
              <Trash2 />
            </Button>
          )}
          {/* A brand-new template can be saved as it is: the starting point is already a usable template. */}
          <Button onClick={save} disabled={saving || (!isNew && !isDirty)}>
            {saving ? "保存中…" : isNew ? "保存为新模板" : "保存"}
          </Button>
        </div>
      </div>

      {listError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-destructive/40 bg-destructive/5 px-6 py-2 text-sm"
        >
          <div className="min-w-0">
            <span className="font-medium text-destructive">模板列表没读出来：</span>
            <span className="break-words text-muted-foreground">{listError}</span>
            <span className="text-muted-foreground"> 下面是一份空白起点，重试成功后才能看到已保存的模板。</span>
          </div>
          <Button variant="outline" size="sm" className="ml-auto" onClick={retryList}>
            重试
          </Button>
        </div>
      )}

      {templates?.length === 0 && (
        <p className="shrink-0 border-b px-6 py-2 text-sm text-muted-foreground">
          还没有保存过模板。下面是一份可以直接用的起点，改成你想要的样子后点「保存为新模板」，它就是你的第一个模板。
        </p>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-[minmax(0,1fr)]">
        <div className="flex min-h-0 min-w-0 flex-col border-r">
          <div className="min-h-0 flex-1 overflow-hidden" aria-label="Typst 模板源码">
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
            <span>右边的预览会跟着源码实时更新。</span>
            <span className="ml-auto" aria-live="polite">
              {isDirty ? "有未保存的修改" : isNew ? "还没有保存为模板" : "所有修改已保存"}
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
