import { describe, it, expect } from "vitest";
import { interfaceLanguage } from "./interfaceLanguage";

const request = (headers: Record<string, string> = {}) => new Request("http://localhost:3000/api/x", { method: "POST", headers });

describe("interfaceLanguage", () => {
  it.each([["zh", "Chinese"], ["en", "English"]])("reads the locale cookie %s as %s", (locale, language) => {
    expect(interfaceLanguage(request({ cookie: `locale=${locale}` }))).toBe(language);
  });

  it("finds the locale cookie among other cookies", () => {
    expect(interfaceLanguage(request({ cookie: "theme=dark; locale=en; mylocale=zh" }))).toBe("English");
  });

  it("ignores the browser's languages", () => {
    expect(interfaceLanguage(request({ cookie: "locale=zh", "accept-language": "en-US,en;q=0.9" }))).toBe("Chinese");
    expect(interfaceLanguage(request({ "accept-language": "zh-CN,zh;q=0.9" }))).toBe("English");
  });

  it("defaults to English with no usable cookie", () => {
    expect(interfaceLanguage(request())).toBe("English");
    expect(interfaceLanguage(request({ cookie: "locale=klingon" }))).toBe("English");
  });
});
