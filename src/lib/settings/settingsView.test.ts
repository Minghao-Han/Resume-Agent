import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/apiClient";
import { errorInfo } from "@/lib/errors";
import { createTranslator } from "@/lib/i18n/translate";
import {
  canTestConnection, changedFields, formFromView, isFormDirty, keyPlaceholder, keyReentryHint, loadErrorText, missingLabels,
  databaseNotice, databaseSectionStatus, formErrors, llmSectionStatus, needsSettingsReminder, parseLlmSettingsView, parseTestResults,
  saveErrorText, testDisabledNote, testErrorText, testResultLines,
} from "./settingsView";

const t = createTranslator("zh");
const en = createTranslator("en");

const view = {
  apiFormat: "chat-completions" as const,
  baseUrl: "https://example.com/v1", modelFast: "gpt-x-mini", modelStandard: "gpt-x", modelStrong: "gpt-x-pro",
  apiKeySet: true, apiKeyLast4: "1234", missing: [],
};

describe("keyPlaceholder", () => {
  it("describes a stored key by its last four characters", () => {
    expect(keyPlaceholder(t, { apiKeySet: true, apiKeyLast4: "5678" })).toBe("已设置（末四位 ••••5678），留空表示不修改");
    expect(keyPlaceholder(en, { apiKeySet: true, apiKeyLast4: "5678" })).toBe("Already set (ends in ••••5678). Leave empty to keep it");
  });

  it("asks for a key when none is stored", () => {
    expect(keyPlaceholder(t, { apiKeySet: false, apiKeyLast4: "" })).toBe("请输入 API 密钥");
  });

  it("omits the last four characters of a short key", () => {
    expect(keyPlaceholder(t, { apiKeySet: true, apiKeyLast4: "" })).toBe("已设置，留空表示不修改");
  });
});

describe("missingLabels", () => {
  it("names the missing items in the interface language", () => {
    expect(missingLabels(t, ["LLM_API_KEY", "LLM_MODEL_FAST"])).toBe("API 密钥、快速模型");
    expect(missingLabels(en, ["LLM_API_KEY", "LLM_MODEL_FAST"])).toBe("API key, Fast model");
  });

  it("keeps a name it does not know as it is", () => {
    expect(missingLabels(t, ["LLM_SOMETHING_NEW"])).toBe("LLM_SOMETHING_NEW");
  });

  it("names the standard and strong tiers", () => {
    expect(missingLabels(t, ["LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"])).toBe("标准模型、强模型");
  });
});

describe("isFormDirty", () => {
  it("is clean right after loading the view", () => {
    expect(isFormDirty(formFromView(view), view)).toBe(false);
  });

  it("is dirty when a model name differs from the saved one", () => {
    expect(isFormDirty({ ...formFromView(view), modelStrong: "gpt-x-pro-2" }, view)).toBe(true);
  });

  it("is dirty while the key box holds text", () => {
    expect(isFormDirty({ ...formFromView(view), apiKey: "sk-new" }, view)).toBe(true);
  });
});

describe("canTestConnection", () => {
  it("allows testing a complete saved configuration", () => {
    expect(canTestConnection(formFromView(view), view)).toBe(true);
  });

  it("refuses while the form has unsaved changes", () => {
    expect(canTestConnection({ ...formFromView(view), baseUrl: "" }, view)).toBe(false);
  });

  it("refuses while the saved configuration is incomplete", () => {
    const incomplete = { ...view, missing: ["LLM_API_KEY"] };
    expect(canTestConnection(formFromView(incomplete), incomplete)).toBe(false);
  });
});

describe("testResultLines", () => {
  it("gives each tier its own outcome line", () => {
    const results = { fast: { ok: true as const }, standard: { ok: true as const }, strong: { ok: false as const, error: errorInfo("LLM_TEST_FAILED", { detail: "model not found" }) } };
    expect(testResultLines(t, results, view)).toEqual([
      { tier: "fast", model: "gpt-x-mini", ok: true, text: "连接正常" },
      { tier: "standard", model: "gpt-x", ok: true, text: "连接正常" },
      { tier: "strong", model: "gpt-x-pro", ok: false, text: "没连上：model not found" },
    ]);
    expect(testResultLines(en, results, view).map((line) => line.text)).toEqual(["Connected", "Connected", "Couldn't connect: model not found"]);
  });

  it("words a timeout by its own code", () => {
    const timedOut = { ok: false as const, error: errorInfo("LLM_TEST_TIMEOUT") };
    expect(testResultLines(t, { fast: timedOut, standard: timedOut, strong: timedOut }, view)[0].text).toBe("没连上：连接超时。");
  });
});

describe("response parsing", () => {
  it("accepts a settings view", () => {
    expect(parseLlmSettingsView(view)).toEqual(view);
  });

  it("rejects a malformed settings view", () => {
    expect(() => parseLlmSettingsView({ ...view, missing: "LLM_API_KEY" })).toThrow();
  });

  it("accepts a failed tier carrying an error code, and refuses one carrying a sentence", () => {
    const ok = { ok: true };
    const failed = { ok: false, error: { code: "LLM_TEST_FAILED", params: { detail: "401" } } };
    expect(parseTestResults({ fast: ok, standard: ok, strong: failed }).strong).toEqual(failed);
    expect(() => parseTestResults({ fast: ok, standard: ok, strong: { ok: false, error: "401" } })).toThrow();
  });

  it("rejects test results missing a tier", () => {
    expect(() => parseTestResults({ fast: { ok: true }, standard: { ok: true } })).toThrow();
  });
});

describe("changedFields", () => {
  it("lists only the fields that differ from the saved view", () => {
    expect(changedFields({ ...formFromView(view), modelStrong: "gpt-x-pro-2", apiKey: "sk-new" }, view)).toEqual(["apiKey", "modelStrong"]);
  });
});

describe("loadErrorText", () => {
  it("gives the server's reason in the interface language", () => {
    const err = new ApiError(errorInfo("REQUEST_FAILED", { status: 500 }), 500);
    expect(loadErrorText(t, err)).toBe("读取设置失败：请求失败（状态码 500）。请刷新页面重试。");
    expect(loadErrorText(en, err)).toBe("Couldn't load the settings: The request failed (status 500). Refresh the page to try again.");
  });

  it("gives a short reason instead of a raw validation or network error", () => {
    expect(loadErrorText(t, new Error('[{"code":"invalid_type"}]'))).toBe("读取设置失败：服务器无响应或返回的内容无法识别。请刷新页面重试。");
  });
});

describe("keyReentryHint", () => {
  it("asks for the key again when the base URL changes and a key is saved", () => {
    expect(keyReentryHint(t, { ...formFromView(view), baseUrl: "https://other.example/v1" }, view)).toBe("更换接口地址需要重新输入密钥");
  });

  it("stays silent while the base URL is unchanged", () => {
    expect(keyReentryHint(t, formFromView(view), view)).toBeNull();
  });

  it("stays silent when no key is saved", () => {
    const noKey = { ...view, apiKeySet: false, apiKeyLast4: "" };
    expect(keyReentryHint(t, { ...formFromView(noKey), baseUrl: "https://other.example/v1" }, noKey)).toBeNull();
  });

  it("ignores surrounding spaces the server trims", () => {
    expect(keyReentryHint(t, { ...formFromView(view), baseUrl: ` ${view.baseUrl} ` }, view)).toBeNull();
  });

  it("stays silent once a new key has been typed", () => {
    expect(keyReentryHint(t, { ...formFromView(view), baseUrl: "https://other.example/v1", apiKey: "sk-new" }, view)).toBeNull();
  });
});

describe("needsSettingsReminder", () => {
  it("is on when something is missing", () => {
    expect(needsSettingsReminder({ ...view, missing: ["LLM_API_KEY"] })).toBe(true);
  });

  it("is off for a complete configuration", () => {
    expect(needsSettingsReminder(view)).toBe(false);
  });

  it("is off for a response it cannot read", () => {
    expect(needsSettingsReminder({ error: "boom" })).toBe(false);
  });
});

describe("testDisabledNote", () => {
  it("is silent when the saved configuration can be tested", () => {
    expect(testDisabledNote(t, formFromView(view), view)).toBeNull();
  });

  it("asks to save first while the form has changes", () => {
    expect(testDisabledNote(t, { ...formFromView(view), modelFast: "other" }, view)).toBe("先保存，再测试");
  });

  it("asks to complete the configuration when something is missing", () => {
    const incomplete = { ...view, missing: ["LLM_API_KEY"] };
    expect(testDisabledNote(t, formFromView(incomplete), incomplete)).toBe("补全并保存后可以测试");
  });
});

describe("formErrors", () => {
  it("accepts the saved form and an empty base URL", () => {
    expect(formErrors(t, formFromView(view))).toEqual({});
    expect(formErrors(t, { ...formFromView(view), baseUrl: "" })).toEqual({});
  });

  it("refuses a base URL that is not http or https", () => {
    expect(formErrors(t, { ...formFromView(view), baseUrl: "example.com/v1" }).baseUrl).toContain("http://");
    expect(formErrors(t, { ...formFromView(view), baseUrl: "ftp://example.com" }).baseUrl).toContain("http://");
  });

  it("refuses a quote in any field and a space inside the key", () => {
    expect(formErrors(t, { ...formFromView(view), modelFast: "gpt'x" }).modelFast).toContain("单引号");
    expect(formErrors(t, { ...formFromView(view), apiKey: "sk a" }).apiKey).toContain("空格");
  });

  it("ignores surrounding spaces the server trims", () => {
    expect(formErrors(t, { ...formFromView(view), apiKey: " sk-new ", baseUrl: " https://example.com/v1 " })).toEqual({});
  });
});

describe("failure messages", () => {
  it("says why a save failed and that the edits are kept", () => {
    expect(saveErrorText(t, new ApiError(errorInfo("INVALID_REQUEST"), 400))).toBe("没保存上：请求内容不合法。你的修改还在，可以再试一次。");
  });

  it("gives a short reason for a network error", () => {
    expect(testErrorText(t, new Error("fetch failed"))).toBe("测试没跑成：服务器无响应或返回的内容无法识别。可以再试一次。");
  });
});

describe("llmSectionStatus", () => {
  it("is quiet for a complete configuration", () => {
    expect(llmSectionStatus(t, view, false)).toEqual({ attention: false, text: "已配置" });
  });

  it("names what is missing", () => {
    expect(llmSectionStatus(t, { ...view, missing: ["LLM_API_KEY"] }, false)).toEqual({ attention: true, text: "缺 API 密钥" });
  });

  it("puts unsaved edits first", () => {
    expect(llmSectionStatus(t, { ...view, missing: ["LLM_API_KEY"] }, true)).toEqual({ attention: true, text: "有未保存的修改" });
  });
});

describe("database section", () => {
  const local = { tursoUrl: "", authTokenSet: false, authTokenLast4: "", active: "local" as const, localUrl: "file:./dev.db", configError: null };
  const turso = { ...local, tursoUrl: "libsql://db.turso.io", authTokenSet: true, active: "turso" as const };

  it("is quiet for the local file and for Turso with a token", () => {
    expect(databaseSectionStatus(t, local, false)).toEqual({ attention: false, text: "本机文件" });
    expect(databaseSectionStatus(t, turso, false)).toEqual({ attention: false, text: "Turso 云数据库" });
    expect(databaseNotice(t, local)).toBeNull();
    expect(databaseNotice(t, turso)).toBeNull();
  });

  it("flags a Turso URL saved without a token", () => {
    const noToken = { ...turso, authTokenSet: false };
    expect(databaseSectionStatus(t, noToken, false)).toEqual({ attention: true, text: "Turso · 缺访问令牌" });
    expect(databaseNotice(t, noToken)?.kind).toBe("token");
  });

  it("flags a saved URL that cannot be used and repeats the reason", () => {
    const invalid = { ...local, tursoUrl: "ftp://x", active: "invalid" as const, configError: errorInfo("TURSO_URL_SCHEME") };
    expect(databaseSectionStatus(t, invalid, false)).toEqual({ attention: true, text: "Turso 地址不可用" });
    expect(databaseNotice(t, invalid)).toMatchObject({ kind: "invalid" });
    expect(databaseNotice(t, invalid)?.description)
      .toBe("数据库地址只支持 libsql://、https:// 或 wss:// 开头。应用暂时读写不了数据，你的经历和简历暂时看不到。本机文件里的数据没有丢。");
    expect(databaseNotice(en, invalid)?.description).toContain("must start with libsql://, https:// or wss://. The app can't read or write data");
  });

  it("puts unsaved edits first", () => {
    expect(databaseSectionStatus(t, turso, true)).toEqual({ attention: true, text: "有未保存的修改" });
  });
});
