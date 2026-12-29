"use client";

import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { cn } from "cn";
import { Check, CircleCheck, CircleX, Database, Languages, Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { DatabaseSettingsCard } from "@/components/DatabaseSettingsCard";
import { useI18n } from "@/components/I18nProvider";
import { SettingsRow as Row } from "@/components/SettingsRow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, apiPost, apiPut } from "@/lib/apiClient";
import { llmApiFormatSchema } from "@/lib/framework/llmFormat";
import { HTML_LANG, LOCALE_NAMES, LOCALES } from "@/lib/i18n/locales";
import { useReportDirty } from "@/lib/unsavedChanges";
import type { LlmSettingsView } from "@/lib/settings/llmSettings";
import {
  LLM_SETTINGS_SAVED_EVENT, TIER_FIELDS, changedFields, formErrors, formFromView, keyPlaceholder, keyReentryHint, llmSectionStatus,
  loadErrorText, missingLabels, parseLlmSettingsView, parseTestResults, saveErrorText, testDisabledNote, testErrorText, testResultLines,
  type SectionStatus, type SettingsForm, type TestResults,
} from "@/lib/settings/settingsView";

const SETTINGS_PATH = "/api/settings/llm";

const SECTIONS = [
  { key: "llm", label: "settings.sections.llm", icon: PlugZap },
  { key: "database", label: "settings.sections.database", icon: Database },
  { key: "language", label: "settings.sections.language", icon: Languages },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

export default function SettingsPage() {
  const { locale, t, setLocale } = useI18n();
  const [section, setSection] = useState<SectionKey>("llm");
  const [view, setView] = useState<LlmSettingsView | null>(null);
  const [form, setForm] = useState<SettingsForm | null>(null);
  // What the load threw, kept as is so its text follows the interface language.
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResults, setTestResults] = useState<TestResults | null>(null);
  // A field's error shows once the user has left it, or after a save attempt.
  const [touched, setTouched] = useState<Partial<Record<keyof SettingsForm, boolean>>>({});
  const [attempted, setAttempted] = useState(false);
  const [databaseDirty, setDatabaseDirty] = useState(false);
  // null until the database card reports its first status.
  const [databaseStatus, setDatabaseStatus] = useState<SectionStatus | null>(null);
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
      .catch((error: unknown) => setLoadError({ error }));
  }, []);

  const loadingStatus: SectionStatus = { attention: false, text: t("settings.status.loading") };
  const statuses: Record<SectionKey, SectionStatus> = {
    llm: loadError ? { attention: true, text: t("settings.status.failed") } : view ? llmSectionStatus(t, view, dirty) : loadingStatus,
    database: databaseStatus ?? loadingStatus,
    language: { attention: false, text: LOCALE_NAMES[locale] },
  };

  function renderModelCard() {
    const header = (
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugZap className="size-4 text-primary" /> {t("settings.sections.llm")}
        </CardTitle>
        <CardDescription>{t("settings.llm.description")}</CardDescription>
      </CardHeader>
    );

    if (loadError) {
      return (
        <Card>
          {header}
          <CardContent>
            <Alert variant="destructive">
              <CircleX />
              <AlertTitle>{t("settings.llm.loadFailedTitle")}</AlertTitle>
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
    const errors = formErrors(t, current);
    const shownError = (field: keyof SettingsForm) => (touched[field] || attempted ? errors[field] : undefined);
    const reentryHint = keyReentryHint(t, current, saved);
    const testNote = testDisabledNote(t, current, saved);
    const results = testResults ? testResultLines(t, testResults, saved) : [];

    async function save() {
      setAttempted(true);
      if (Object.keys(errors).length > 0) {
        toast.error(t("settings.llm.toast.invalidTitle"), { description: t("settings.llm.toast.invalidDescription") });
        return;
      }
      saveCount.current += 1;
      setSaving(true);
      try {
        const next = parseLlmSettingsView(await apiPut<unknown>(SETTINGS_PATH, current));
        setView(next);
        setForm(formFromView(next));
        setTestResults(null);
        setTouched({});
        setAttempted(false);
        toast.success(t("settings.llm.toast.savedTitle"), {
          description: next.missing.length > 0
            ? t("settings.llm.toast.savedMissing", { missing: missingLabels(t, next.missing) })
            : t("settings.llm.toast.savedDescription"),
        });
        window.dispatchEvent(new Event(LLM_SETTINGS_SAVED_EVENT));
      } catch (err) {
        toast.error(saveErrorText(t, err), { description: reentryHint ?? undefined });
      } finally {
        setSaving(false);
      }
    }

    async function test() {
      const startedAt = saveCount.current;
      setTesting(true);
      setTestResults(null);
      try {
        const tested = parseTestResults(await apiPost<unknown>(`${SETTINGS_PATH}/test`, {}));
        if (saveCount.current === startedAt) setTestResults(tested);
      } catch (err) {
        if (saveCount.current === startedAt) {
          setTestResults(null);
          toast.error(testErrorText(t, err));
        }
      } finally {
        setTesting(false);
      }
    }

    const bind = (name: Exclude<keyof SettingsForm, "apiFormat">) => ({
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
            <p className="text-sm text-warning">{t("settings.llm.missingNotice", { missing: missingLabels(t, saved.missing) })}</p>
          )}
          <Row
            label={t("settings.llm.apiFormat.label")}
            changed={changed.includes("apiFormat")}
            hint={t("settings.llm.apiFormat.hint")}
          >
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-ring disabled:opacity-50"
              value={current.apiFormat}
              disabled={saving}
              onChange={(event) => {
                const parsed = llmApiFormatSchema.safeParse(event.target.value);
                if (parsed.success) setForm((fields) => fields && { ...fields, apiFormat: parsed.data });
              }}
            >
              <option value="chat-completions">Chat Completions</option>
              <option value="responses">Responses</option>
            </select>
          </Row>
          <Row
            label={t("settings.llm.baseUrl.label")}
            changed={changed.includes("baseUrl")}
            error={shownError("baseUrl")}
            hint={t("settings.llm.baseUrl.hint")}
          >
            <Input placeholder={t("settings.llm.baseUrl.placeholder")} {...bind("baseUrl")} />
          </Row>
          <Row
            label={t("settings.llm.apiKey.label")}
            changed={changed.includes("apiKey")}
            error={shownError("apiKey")}
            hint={reentryHint ?? t("settings.secret.hint")}
            hintTone={reentryHint ? "warning" : "muted"}
          >
            <Input type="password" autoComplete="new-password" placeholder={keyPlaceholder(t, saved)} {...bind("apiKey")} />
          </Row>
          <div className="grid gap-4 sm:grid-cols-3" aria-live="polite">
            {TIER_FIELDS.map(({ tier, field, label, hint }) => {
              // Show results only for the saved API and model.
              const result = current.apiFormat === saved.apiFormat && current.baseUrl.trim() === saved.baseUrl
                ? results.find((line) => line.tier === tier && line.model === current[field])
                : undefined;
              return (
                <Row
                  key={tier}
                  label={t(label)}
                  changed={changed.includes(field)}
                  error={shownError(field)}
                  hint={testing ? (
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="size-3 animate-spin" /> {t("settings.actions.testing")}
                    </span>
                  ) : result ? (
                    <span className={cn("flex items-start gap-1.5", result.ok ? "text-success" : "text-destructive")}>
                      {result.ok ? <CircleCheck className="mt-0.5 size-3 shrink-0" /> : <CircleX className="mt-0.5 size-3 shrink-0" />}
                      <span className="min-w-0 break-words">{result.text}</span>
                    </span>
                  ) : t(hint)}
                >
                  <Input className="font-mono text-xs" {...bind(field)} />
                </Row>
              );
            })}
          </div>
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-3 border-t">
          <span className="mr-auto text-sm text-muted-foreground">{dirty ? t("settings.status.unsaved") : t("settings.status.allSaved")}</span>
          {testNote && <span className="text-xs text-muted-foreground">{testNote}</span>}
          <Button type="button" variant="outline" onClick={test} disabled={testing || testNote !== null}>
            {testing && <Loader2 className="animate-spin" />} {t("settings.actions.testConnection")}
          </Button>
          <Button type="button" onClick={save} disabled={saving || !dirty}>
            {saving && <Loader2 className="animate-spin" />} {saving ? t("settings.actions.saving") : t("settings.actions.save")}
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <div className="grid h-full grid-cols-[15rem_1fr]">
      <aside className="flex min-h-0 flex-col border-r">
        <div className="p-4">
          <h1 className="font-display text-lg font-semibold">{t("settings.title")}</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("settings.subtitle")}</p>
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
                    <span className="block font-medium">{t(label)}</span>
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
          {/* The sections stay mounted so switching between them keeps unsaved edits and test results. */}
          <div hidden={section !== "llm"}>{renderModelCard()}</div>
          <div hidden={section !== "database"}>
            <DatabaseSettingsCard onDirtyChange={setDatabaseDirty} onStatusChange={setDatabaseStatus} />
          </div>
          <div hidden={section !== "language"}>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Languages className="size-4 text-primary" /> {t("settings.sections.language")}
                </CardTitle>
                <CardDescription>{t("settings.language.description")}</CardDescription>
              </CardHeader>
              <CardContent>
                <div role="radiogroup" aria-label={t("settings.sections.language")} className="grid max-w-md grid-cols-2 gap-3">
                  {LOCALES.map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={option === locale}
                      lang={HTML_LANG[option]}
                      onClick={() => setLocale(option)}
                      className={cn(
                        "flex items-center justify-between rounded-md border bg-background px-4 py-3 text-left text-sm transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                        option === locale && "border-primary bg-accent font-medium",
                      )}
                    >
                      {LOCALE_NAMES[option]}
                      {option === locale && <Check className="size-4 text-primary" />}
                    </button>
                  ))}
                </div>
                <p className="mt-3 text-xs text-muted-foreground">{t("settings.language.hint")}</p>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>
    </div>
  );
}
