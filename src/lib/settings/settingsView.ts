// Browser-side helpers for the /settings page and the navigation reminder. Imports only zod and types,
// so nothing server-only reaches the client bundle.
import { z } from "zod";
import { ApiError } from "@/lib/apiClient";
import type { ModelTier } from "@/lib/framework";
import type { LlmSettingsInput, LlmSettingsView, TierTestResult } from "./llmSettings";

export type SettingsForm = LlmSettingsInput;

const viewSchema: z.ZodType<LlmSettingsView> = z.object({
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
  z.object({ ok: z.literal(false), error: z.string() }),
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

/** Only a server-given reason is shown as is; a validation or network error gets a short Chinese reason. */
export function loadErrorText(err: unknown): string {
  const reason = err instanceof ApiError ? err.message : "服务器无响应或返回的内容无法识别";
  return `读取设置失败:${reason.replace(/。$/, "")}。请刷新页面重试。`;
}

export function keyPlaceholder(view: Pick<LlmSettingsView, "apiKeySet" | "apiKeyLast4">): string {
  if (!view.apiKeySet) return "请输入 API 密钥";
  return view.apiKeyLast4 === "" ? "已设置,留空表示不修改" : `已设置(末四位 ••••${view.apiKeyLast4}),留空表示不修改`;
}

const MISSING_LABELS: Record<string, string> = {
  LLM_API_KEY: "API 密钥",
  LLM_MODEL_FAST: "快档模型",
  LLM_MODEL_STANDARD: "中档模型",
  LLM_MODEL_STRONG: "强档模型",
};

export function missingLabels(missing: string[]): string {
  return missing.map((name) => (Object.hasOwn(MISSING_LABELS, name) ? MISSING_LABELS[name] : name)).join("、");
}

/** The form as loaded from the saved view; the key box always starts empty. */
export function formFromView(view: LlmSettingsView): SettingsForm {
  return { baseUrl: view.baseUrl, apiKey: "", modelFast: view.modelFast, modelStandard: view.modelStandard, modelStrong: view.modelStrong };
}

/** Fields whose value differs from the saved view; any text in the key box counts as a change. */
export function changedFields(form: SettingsForm, view: LlmSettingsView): (keyof SettingsForm)[] {
  const saved = formFromView(view);
  return (Object.keys(saved) as (keyof SettingsForm)[]).filter((field) => form[field] !== saved[field]);
}

/** The server refuses a new base URL without the key, so say so before the user saves (until a key is typed). */
export function keyReentryHint(form: SettingsForm, view: LlmSettingsView): string | null {
  if (form.apiKey.trim() !== "") return null;
  return view.apiKeySet && form.baseUrl.trim() !== view.baseUrl ? "更换接口地址需要重新输入密钥" : null;
}

export function isFormDirty(form: SettingsForm, view: LlmSettingsView): boolean {
  return changedFields(form, view).length > 0;
}

/** The test always runs against the saved configuration, so it needs a clean form and nothing missing. */
export function canTestConnection(form: SettingsForm, view: LlmSettingsView): boolean {
  return !isFormDirty(form, view) && view.missing.length === 0;
}

const TIER_ROWS: { tier: ModelTier; label: string; model: "modelFast" | "modelStandard" | "modelStrong" }[] = [
  { tier: "fast", label: "快档", model: "modelFast" },
  { tier: "standard", label: "中档", model: "modelStandard" },
  { tier: "strong", label: "强档", model: "modelStrong" },
];

export function testResultLines(results: TestResults, view: LlmSettingsView): { ok: boolean; text: string }[] {
  return TIER_ROWS.map(({ tier, label, model }) => {
    const result = results[tier];
    const head = `${label}(${view[model]}):`;
    return result.ok ? { ok: true, text: `${head}成功` } : { ok: false, text: `${head}失败 — ${result.error}` };
  });
}
