import { describe, expect, it } from "vitest";
import { AppError, englishErrorText, errorInfo, errorText, isErrorInfo, toErrorInfo } from "@/lib/errors";
import { resolveLocale } from "./locales";
import { en } from "./messages/en";
import { zh } from "./messages/zh";
import { createTranslator, hasMessage } from "./translate";

/** Every dotted key of a message tree, with each key's placeholders. Plural forms count as one key. */
function keysOf(node: unknown, prefix = ""): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  for (const [name, value] of Object.entries(node as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${name}` : name;
    if (typeof value === "string") keys.set(key, placeholders(value));
    else if (typeof (value as { other?: unknown }).other === "string") {
      keys.set(key, [...new Set(Object.values(value as Record<string, string>).flatMap(placeholders))]);
    } else for (const [k, v] of keysOf(value, key)) keys.set(k, v);
  }
  return keys;
}

describe("message files", () => {
  const zhKeys = keysOf(zh);
  const enKeys = keysOf(en);

  it("have the same keys in every language", () => {
    expect([...enKeys.keys()].sort()).toEqual([...zhKeys.keys()].sort());
  });

  it("use the same placeholders for a key in every language", () => {
    const different = [...zhKeys].filter(([key, names]) => [...names].sort().join() !== [...(enKeys.get(key) ?? [])].sort().join());
    expect(different.map(([key]) => key)).toEqual([]);
  });

  it("keep Chinese out of the English messages", () => {
    const chinese = JSON.stringify(en).match(/[一-鿿]+/g) ?? [];
    // The language switch shows each language's own name, which lives in locales.ts, not here.
    expect(chinese).toEqual([]);
  });
});

describe("createTranslator", () => {
  it("fills placeholders and picks the plural form by count", () => {
    const t = createTranslator("en");
    expect(t("home.cards.resumesCount", { count: 1 })).toBe("1 resume");
    expect(t("home.cards.resumesCount", { count: 13 })).toBe("13 resumes");
    expect(createTranslator("zh")("home.cards.resumesCount", { count: 13 })).toBe("13 份简历");
  });

  it("knows which keys exist", () => {
    expect(hasMessage("errors.NOT_FOUND")).toBe(true);
    expect(hasMessage("errors.NO_SUCH_CODE")).toBe(false);
  });
});

describe("resolveLocale", () => {
  it("uses the saved choice, and English when there is none or it is not a supported language", () => {
    expect(resolveLocale("zh")).toBe("zh");
    expect(resolveLocale("en")).toBe("en");
    expect(resolveLocale("klingon")).toBe("en");
    expect(resolveLocale(null)).toBe("en");
  });
});

describe("errors", () => {
  it("turn a code into text in the language asked for, causes included", () => {
    const info = errorInfo("INTERNAL_ERROR", { detail: "disk gone" }, [errorInfo("NOT_FOUND")]);
    expect(errorText(createTranslator("zh"), info)).toBe("服务器出错了：disk gone找不到这条内容，它可能已经被删除。");
    expect(englishErrorText(errorInfo("REQUEST_FAILED", { status: 502 }))).toBe("The request failed (status 502).");
  });

  it("carry the code on AppError and fall back to INTERNAL_ERROR for anything else", () => {
    const err = new AppError("NOT_FOUND", undefined, { status: 404 });
    expect([err.message, err.status, toErrorInfo(err)]).toEqual(["This item wasn't found. It may have been deleted.", 404, { code: "NOT_FOUND" }]);
    expect(toErrorInfo(new Error("boom"))).toEqual({ code: "INTERNAL_ERROR", params: { detail: "boom" } });
  });

  it("recognise only known codes as ErrorInfo", () => {
    expect(isErrorInfo({ code: "NOT_FOUND" })).toBe(true);
    expect(isErrorInfo({ code: "WHATEVER" })).toBe(false);
    expect(isErrorInfo("请求内容不合法。")).toBe(false);
  });
});
