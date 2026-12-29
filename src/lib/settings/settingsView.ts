// Browser-side helpers for the /settings page and the navigation reminder. Imports only zod, the shared
// error and message helpers, and types, so nothing server-only reaches the client bundle.
import { z } from "zod";
import { ApiError } from "@/lib/apiClient";
import { errorInfoSchema, errorText } from "@/lib/errors";
import { DEFAULT_LLM_API_FORMAT, llmApiFormatSchema, type LlmApiFormat } from "@/lib/framework/llmFormat";
import type { ModelTier } from "@/lib/framework";
import type { MessageKey, Translate } from "@/lib/i18n/translate";
import type { DatabaseSettingsView } from "./databaseSettings";
import type { LlmSettingsInput, LlmSettingsView, TierTestResult } from "./llmSettings";

export type SettingsForm = LlmSettingsInput & { apiFormat: LlmApiFormat };

const viewSchema = z.object({
  apiFormat: llmApiFormatSchema.nullable().default(DEFAULT_LLM_API_FORMAT),
  baseUrl: z.string(),
  modelFast: z.string(),
  modelStandard: z.string(),
  modelStrong: z.string(),
  apiKeySet: z.boolean(),
  apiKeyLast4: z.string(),
  missing: z.array(z.string()),
});

const tierResultSchema: z.ZodType<TierTestResult> = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: errorInfoSchema }),
]);

const testResultsSchema = z.object({ fast: tierResultSchema, standard: tierResultSchema, strong: tierResultSchema });

export type TestResults = Record<ModelTier, TierTestResult>;

/** Validates a `GET`/`PUT /api/settings/llm` response; throws when it is malformed. */
export function parseLlmSettingsView(data: unknown): LlmSettingsView {
  return viewSchema.parse(data);
}

/** Validates a `POST /api/settings/llm/test` response; throws when it is malformed. */
export function parseTestResults(data: unknown): TestResults {
  return testResultsSchema.parse(data);
}

/** Fired by the settings page after a successful save so the navigation refreshes its reminder. */
export const LLM_SETTINGS_SAVED_EVENT = "llm-settings-saved";

/** True when a settings view response reports missing items; false for anything unreadable. */
export function needsSettingsReminder(data: unknown): boolean {
  const parsed = viewSchema.safeParse(data);
  return parsed.success && parsed.data.missing.length > 0;
}

/** Why a request failed, as a whole sentence: the server's error code, or that nothing readable came back. */
function reasonText(t: Translate, err: unknown): string {
  return err instanceof ApiError ? errorText(t, err.info) : t("settings.unreadableResponse");
}

export function loadErrorText(t: Translate, err: unknown): string {
  return t("settings.loadFailed", { reason: reasonText(t, err) });
}

export function keyPlaceholder(t: Translate, view: Pick<LlmSettingsView, "apiKeySet" | "apiKeyLast4">): string {
  if (!view.apiKeySet) return t("settings.llm.apiKey.placeholder");
  return view.apiKeyLast4 === "" ? t("settings.secret.set") : t("settings.secret.setLast4", { last4: view.apiKeyLast4 });
}

const MISSING_LABELS: Record<string, MessageKey> = {
  LLM_API_KEY: "settings.llm.apiKey.label",
  LLM_API_FORMAT: "settings.llm.apiFormat.label",
  LLM_MODEL_FAST: "settings.llm.tiers.fast.label",
  LLM_MODEL_STANDARD: "settings.llm.tiers.standard.label",
  LLM_MODEL_STRONG: "settings.llm.tiers.strong.label",
};

/** The missing settings by the names the settings page gives them, as one inline list. */
export function missingLabels(t: Translate, missing: string[]): string {
  return missing.map((name) => (Object.hasOwn(MISSING_LABELS, name) ? t(MISSING_LABELS[name]) : name)).join(t("common.listSeparator"));
}

/** The form as loaded from the saved view; the key box always starts empty. */
export function formFromView(view: LlmSettingsView): SettingsForm {
  return {
    apiFormat: view.apiFormat ?? DEFAULT_LLM_API_FORMAT,
    baseUrl: view.baseUrl,
    apiKey: "",
    modelFast: view.modelFast,
    modelStandard: view.modelStandard,
    modelStrong: view.modelStrong,
  };
}

/** Fields whose value differs from the saved view; any text in the key box counts as a change. */
export function changedFields(form: SettingsForm, view: LlmSettingsView): (keyof SettingsForm)[] {
  const saved = { ...formFromView(view), apiFormat: view.apiFormat };
  return (Object.keys(saved) as (keyof SettingsForm)[]).filter((field) => form[field] !== saved[field]);
}

/** The server refuses a new base URL without the key, so say so before the user saves (until a key is typed). */
export function keyReentryHint(t: Translate, form: SettingsForm, view: LlmSettingsView): string | null {
  if (form.apiKey.trim() !== "") return null;
  return view.apiKeySet && form.baseUrl.trim() !== view.baseUrl ? t("settings.llm.apiKey.reentry") : null;
}

export function isFormDirty(form: SettingsForm, view: LlmSettingsView): boolean {
  return changedFields(form, view).length > 0;
}

/** The test always runs against the saved configuration, so it needs a clean form and nothing missing. */
export function canTestConnection(form: SettingsForm, view: LlmSettingsView): boolean {
  return !isFormDirty(form, view) && view.missing.length === 0;
}

type ModelField = "modelFast" | "modelStandard" | "modelStrong";

/** The three model fields of the settings form, in the order they are shown, with what each tier is used for. */
export const TIER_FIELDS: { tier: ModelTier; field: ModelField; label: MessageKey; hint: MessageKey }[] = [
  { tier: "fast", field: "modelFast", label: "settings.llm.tiers.fast.label", hint: "settings.llm.tiers.fast.hint" },
  { tier: "standard", field: "modelStandard", label: "settings.llm.tiers.standard.label", hint: "settings.llm.tiers.standard.hint" },
  { tier: "strong", field: "modelStrong", label: "settings.llm.tiers.strong.label", hint: "settings.llm.tiers.strong.hint" },
];

/** `model` is the saved model name the test ran against. */
export type TierResultLine = { tier: ModelTier; model: string; ok: boolean; text: string };

/** One line per tier, shown under that tier's model field. */
export function testResultLines(t: Translate, results: TestResults, view: LlmSettingsView): TierResultLine[] {
  return TIER_FIELDS.map(({ tier, field }) => {
    const result = results[tier];
    const model = view[field];
    return result.ok ? { tier, model, ok: true, text: t("settings.llm.test.ok") } : { tier, model, ok: false, text: errorText(t, result.error) };
  });
}

/** Why the connection test is disabled, or null when it is enabled. */
export function testDisabledNote(t: Translate, form: SettingsForm, view: LlmSettingsView): string | null {
  if (canTestConnection(form, view)) return null;
  return isFormDirty(form, view) ? t("settings.llm.test.saveFirst") : t("settings.llm.test.completeFirst");
}

/**
 * What the server would refuse, said next to the field before the request is sent. Mirrors
 * `llmSettingsInputSchema`: no quote or control character anywhere, an http(s) base URL, a key without spaces.
 */
export function formErrors(t: Translate, form: SettingsForm): Partial<Record<keyof SettingsForm, string>> {
  const errors: Partial<Record<keyof SettingsForm, string>> = {};
  for (const field of Object.keys(form) as (keyof SettingsForm)[]) {
    if (/['\p{Cc}]/u.test(form[field].trim())) errors[field] = t("settings.llm.unsafeText");
  }
  const url = form.baseUrl.trim();
  if (url !== "" && !errors.baseUrl && !isHttpUrl(url)) errors.baseUrl = t("settings.llm.baseUrl.invalid");
  if (!errors.apiKey && /\s/.test(form.apiKey.trim())) errors.apiKey = t("settings.llm.apiKey.spaces");
  return errors;
}

function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** A failed save: what happened, why, and that nothing typed was lost. */
export function saveErrorText(t: Translate, err: unknown): string {
  return t("settings.saveFailed", { reason: reasonText(t, err) });
}

/** A connection test that could not run at all (as opposed to a tier that failed). */
export function testErrorText(t: Translate, err: unknown): string {
  return t("settings.llm.test.failed", { reason: reasonText(t, err) });
}

/** The one-line status under a section's name in the settings list; `attention` turns it amber. */
export type SectionStatus = { attention: boolean; text: string };

export function llmSectionStatus(t: Translate, view: LlmSettingsView, dirty: boolean): SectionStatus {
  if (dirty) return { attention: true, text: t("settings.status.unsaved") };
  if (view.missing.length > 0) return { attention: true, text: t("settings.status.missing", { missing: missingLabels(t, view.missing) }) };
  return { attention: false, text: t("settings.status.configured") };
}

export function databaseSectionStatus(t: Translate, view: DatabaseSettingsView, dirty: boolean): SectionStatus {
  if (dirty) return { attention: true, text: t("settings.status.unsaved") };
  if (view.active === "invalid") return { attention: true, text: t("settings.status.tursoInvalid") };
  if (view.active === "turso") {
    return view.authTokenSet ? { attention: false, text: t("settings.status.turso") } : { attention: true, text: t("settings.status.tursoNoToken") };
  }
  return { attention: false, text: t("settings.status.local") };
}

/** The amber notice of the database section: a saved Turso URL that cannot work as it is. */
export type DatabaseNotice = { kind: "token" | "invalid"; title: string; description: string };

export function databaseNotice(t: Translate, view: DatabaseSettingsView): DatabaseNotice | null {
  if (view.active === "invalid") {
    return {
      kind: "invalid",
      title: t("settings.database.notice.invalidTitle"),
      description: t("settings.database.notice.invalidDescription", { reason: view.configError ? errorText(t, view.configError) : "" }),
    };
  }
  if (view.active === "turso" && !view.authTokenSet) {
    return {
      kind: "token",
      title: t("settings.database.notice.tokenTitle"),
      description: t("settings.database.notice.tokenDescription"),
    };
  }
  return null;
}
