// Browser-side helpers for the /settings page and the navigation reminder. Imports only zod and types,
// so nothing server-only reaches the client bundle.
import { z } from "zod";
import { ApiError } from "@/lib/apiClient";
import type { ModelTier } from "@/lib/framework";
import type { DatabaseSettingsView } from "./databaseSettings";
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
  LLM_MODEL_FAST: "快速模型",
  LLM_MODEL_STANDARD: "标准模型",
  LLM_MODEL_STRONG: "强模型",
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

type ModelField = "modelFast" | "modelStandard" | "modelStrong";

/** The three model fields of the settings form, in the order they are shown, with what each tier is used for. */
export const TIER_FIELDS: { tier: ModelTier; field: ModelField; label: string; hint: string }[] = [
  { tier: "fast", field: "modelFast", label: "快速模型", hint: "读 JD、打标签这类简单步骤" },
  { tier: "standard", field: "modelStandard", label: "标准模型", hint: "挑选经历、对话修改" },
  { tier: "strong", field: "modelStrong", label: "强模型", hint: "撰写简历正文" },
];

/** `model` is the saved model name the test ran against. */
export type TierResultLine = { tier: ModelTier; model: string; ok: boolean; text: string };

/** One line per tier, shown under that tier's model field. */
export function testResultLines(results: TestResults, view: LlmSettingsView): TierResultLine[] {
  return TIER_FIELDS.map(({ tier, field }) => {
    const result = results[tier];
    const model = view[field];
    return result.ok ? { tier, model, ok: true, text: "连接正常" } : { tier, model, ok: false, text: `没连上：${result.error}` };
  });
}

/** Why "测试连接" is disabled, or null when it is enabled. */
export function testDisabledNote(form: SettingsForm, view: LlmSettingsView): string | null {
  if (canTestConnection(form, view)) return null;
  return isFormDirty(form, view) ? "先保存，再测试" : "补全并保存后可以测试";
}

/**
 * What the server would refuse, said next to the field before the request is sent. Mirrors
 * `llmSettingsInputSchema`: no quote or control character anywhere, an http(s) base URL, a key without spaces.
 */
export function formErrors(form: SettingsForm): Partial<Record<keyof SettingsForm, string>> {
  const errors: Partial<Record<keyof SettingsForm, string>> = {};
  for (const field of Object.keys(form) as (keyof SettingsForm)[]) {
    if (/['\p{Cc}]/u.test(form[field].trim())) errors[field] = "不能包含单引号或换行，请删掉后再保存。";
  }
  const url = form.baseUrl.trim();
  if (url !== "" && !errors.baseUrl && !isHttpUrl(url)) errors.baseUrl = "地址要以 http:// 或 https:// 开头，如 https://example.com/v1。";
  if (!errors.apiKey && /\s/.test(form.apiKey.trim())) errors.apiKey = "密钥中间不能有空格，检查一下是不是多粘贴了内容。";
  return errors;
}

function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function reasonOf(err: unknown): string {
  const reason = err instanceof ApiError ? err.message : "服务器无响应或返回的内容无法识别";
  return reason.replace(/[。.]$/, "");
}

/** A failed save: what happened, why, and that nothing typed was lost. */
export function saveErrorText(err: unknown): string {
  return `没保存上：${reasonOf(err)}。你的修改还在，可以再试一次。`;
}

/** A connection test that could not run at all (as opposed to a tier that failed). */
export function testErrorText(err: unknown): string {
  return `测试没跑成：${reasonOf(err)}。可以再试一次。`;
}

/** The one-line status under a section's name in the settings list; `attention` turns it amber. */
export type SectionStatus = { attention: boolean; text: string };

export function llmSectionStatus(view: LlmSettingsView, dirty: boolean): SectionStatus {
  if (dirty) return { attention: true, text: "有未保存的修改" };
  if (view.missing.length > 0) return { attention: true, text: `缺 ${missingLabels(view.missing)}` };
  return { attention: false, text: "已配置" };
}

export function databaseSectionStatus(view: DatabaseSettingsView, dirty: boolean): SectionStatus {
  if (dirty) return { attention: true, text: "有未保存的修改" };
  if (view.active === "invalid") return { attention: true, text: "Turso 地址不可用" };
  if (view.active === "turso") {
    return view.authTokenSet ? { attention: false, text: "Turso 云数据库" } : { attention: true, text: "Turso · 缺访问令牌" };
  }
  return { attention: false, text: "本机文件" };
}

/** The amber notice of the database section: a saved Turso URL that cannot work as it is. */
export type DatabaseNotice = { kind: "token" | "invalid"; title: string; description: string };

export function databaseNotice(view: DatabaseSettingsView): DatabaseNotice | null {
  if (view.active === "invalid") {
    return {
      kind: "invalid",
      title: "已保存的 Turso 地址不可用",
      description: `${view.configError}应用暂时读写不了数据，你的经历和简历暂时看不到。本机文件里的数据没有丢。`,
    };
  }
  if (view.active === "turso" && !view.authTokenSet) {
    return {
      kind: "token",
      title: "Turso 地址已保存，但还缺访问令牌",
      description: "没有令牌时读写会失败，你的经历和简历暂时看不到。本机文件里的数据没有丢。",
    };
  }
  return null;
}
