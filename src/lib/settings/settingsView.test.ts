import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/apiClient";
import {
  canTestConnection, changedFields, formFromView, isFormDirty, keyPlaceholder, keyReentryHint, loadErrorText, missingLabels,
  needsSettingsReminder, parseLlmSettingsView, parseTestResults, testResultLines,
} from "./settingsView";

const view = {
  baseUrl: "https://example.com/v1", modelFast: "gpt-x-mini", modelStandard: "gpt-x", modelStrong: "gpt-x-pro",
  apiKeySet: true, apiKeyLast4: "1234", missing: [],
};

describe("keyPlaceholder", () => {
  it("describes a stored key by its last four characters", () => {
    expect(keyPlaceholder({ apiKeySet: true, apiKeyLast4: "5678" })).toBe("已设置(末四位 ••••5678),留空表示不修改");
  });

  it("asks for a key when none is stored", () => {
    expect(keyPlaceholder({ apiKeySet: false, apiKeyLast4: "" })).toBe("请输入 API 密钥");
  });

  it("omits the last four characters of a short key", () => {
    expect(keyPlaceholder({ apiKeySet: true, apiKeyLast4: "" })).toBe("已设置,留空表示不修改");
  });
});

describe("missingLabels", () => {
  it("names the missing items in Chinese", () => {
    expect(missingLabels(["LLM_API_KEY", "LLM_MODEL_FAST"])).toBe("API 密钥、快档模型");
  });

  it("names the standard and strong tiers", () => {
    expect(missingLabels(["LLM_MODEL_STANDARD", "LLM_MODEL_STRONG"])).toBe("中档模型、强档模型");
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
  it("shows each tier with its model and outcome", () => {
    const results = { fast: { ok: true as const }, standard: { ok: true as const }, strong: { ok: false as const, error: "model not found" } };
    expect(testResultLines(results, view)).toEqual([
      { ok: true, text: "快档(gpt-x-mini):成功" },
      { ok: true, text: "中档(gpt-x):成功" },
      { ok: false, text: "强档(gpt-x-pro):失败 — model not found" },
    ]);
  });
});

describe("response parsing", () => {
  it("accepts a settings view", () => {
    expect(parseLlmSettingsView(view)).toEqual(view);
  });

  it("rejects a malformed settings view", () => {
    expect(() => parseLlmSettingsView({ ...view, missing: "LLM_API_KEY" })).toThrow();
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
  it("does not double the full stop of a server reason that has one", () => {
    expect(loadErrorText(new ApiError("请求失败(状态码 500)。"))).toBe("读取设置失败:请求失败(状态码 500)。请刷新页面重试。");
  });

  it("adds a full stop to a server reason without one", () => {
    expect(loadErrorText(new ApiError("disk gone"))).toBe("读取设置失败:disk gone。请刷新页面重试。");
  });

  it("gives a short Chinese reason instead of a raw validation or network error", () => {
    expect(loadErrorText(new Error('[{"code":"invalid_type"}]'))).toBe("读取设置失败:服务器无响应或返回的内容无法识别。请刷新页面重试。");
  });
});

describe("keyReentryHint", () => {
  it("asks for the key again when the base URL changes and a key is saved", () => {
    expect(keyReentryHint({ ...formFromView(view), baseUrl: "https://other.example/v1" }, view)).toBe("更换接口地址需要重新输入密钥");
  });

  it("stays silent while the base URL is unchanged", () => {
    expect(keyReentryHint(formFromView(view), view)).toBeNull();
  });

  it("stays silent when no key is saved", () => {
    const noKey = { ...view, apiKeySet: false, apiKeyLast4: "" };
    expect(keyReentryHint({ ...formFromView(noKey), baseUrl: "https://other.example/v1" }, noKey)).toBeNull();
  });

  it("ignores surrounding spaces the server trims", () => {
    expect(keyReentryHint({ ...formFromView(view), baseUrl: ` ${view.baseUrl} ` }, view)).toBeNull();
  });

  it("stays silent once a new key has been typed", () => {
    expect(keyReentryHint({ ...formFromView(view), baseUrl: "https://other.example/v1", apiKey: "sk-new" }, view)).toBeNull();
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
