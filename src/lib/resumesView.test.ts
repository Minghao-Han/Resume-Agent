import { describe, expect, it } from "vitest";
import { createTranslator } from "@/lib/i18n/translate";
import { generatedLine, matchesResumeQuery, resumeDateFormat, resumeTarget, resumeTitle } from "./resumesView";

const zh = createTranslator("zh");
const en = createTranslator("en");

const full = { label: "后端简历 v2", company: "字节跳动", targetRoleTag: "后端工程师" };
const companyOnly = { ...full, targetRoleTag: "" };
const bare = { label: "后端简历 v2", company: "", targetRoleTag: "" };

// Built from local date parts, so the expectations hold in any time zone.
const createdAt = new Date(2026, 11, 24, 20, 10).toISOString();

describe("resumeTitle", () => {
  it("joins company and role, falls back to whichever exists, then to the label", () => {
    expect(resumeTitle(full)).toBe("字节跳动-后端工程师");
    expect(resumeTitle(companyOnly)).toBe("字节跳动");
    expect(resumeTitle(bare)).toBe("后端简历 v2");
  });
});

describe("resumeTarget", () => {
  it("shows the user's company and role as they are, in any language", () => {
    expect(resumeTarget(full, zh)).toBe("字节跳动 · 后端工程师");
    expect(resumeTarget(full, en)).toBe("字节跳动 · 后端工程师");
    expect(resumeTarget(companyOnly, en)).toBe("字节跳动");
  });

  it("says so in the interface language when the resume has no job", () => {
    expect(resumeTarget(bare, zh)).toBe("没有对应职位");
    expect(resumeTarget(bare, en)).toBe("No job");
  });
});

describe("matchesResumeQuery", () => {
  it("matches title, label, company and role, ignoring case and outer spaces", () => {
    expect(matchesResumeQuery(full, "")).toBe(true);
    expect(matchesResumeQuery(full, "  ")).toBe(true);
    expect(matchesResumeQuery(full, " 字节 ")).toBe(true);
    expect(matchesResumeQuery(full, "V2")).toBe(true);
    expect(matchesResumeQuery(full, "字节跳动-后端")).toBe(true);
    expect(matchesResumeQuery(full, "前端")).toBe(false);
  });

  it("does not match the fallback text of a resume without a job", () => {
    expect(matchesResumeQuery(bare, "没有对应职位")).toBe(false);
  });
});

describe("resumeDateFormat", () => {
  it("formats dates in the interface language", () => {
    expect(resumeDateFormat("zh").short(createdAt)).toBe("12/24");
    expect(resumeDateFormat("en").short(createdAt)).toBe("12/24");
    expect(resumeDateFormat("zh").full(createdAt)).toBe("2026年12月24日 20:10");
    expect(resumeDateFormat("en").full(createdAt)).toMatch(/^Dec 24, 2026, 8:10\sPM$/);
  });
});

describe("generatedLine", () => {
  it("adds the page count once it is known", () => {
    expect(generatedLine(zh, createdAt, null)).toBe("生成于 2026年12月24日 20:10");
    expect(generatedLine(zh, createdAt, 1)).toBe("生成于 2026年12月24日 20:10 · 1 页");
  });

  it("uses plural forms in English", () => {
    expect(generatedLine(en, createdAt, 1)).toMatch(/^Generated Dec 24, 2026, 8:10\sPM · 1 page$/);
    expect(generatedLine(en, createdAt, 2)).toMatch(/ · 2 pages$/);
    expect(generatedLine(en, createdAt, null)).toMatch(/^Generated Dec 24, 2026, 8:10\sPM$/);
  });
});
