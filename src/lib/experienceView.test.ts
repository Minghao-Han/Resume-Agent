import { describe, expect, it } from "vitest";
import { experienceName, highlightMentionLabel, STARQ_FIELDS, typeLabel } from "./experienceView";
import { createTranslator } from "./i18n/translate";

const zh = createTranslator("zh");
const en = createTranslator("en");

describe("typeLabel", () => {
  it("names the stored type in the interface language", () => {
    expect([typeLabel("intern", zh), typeLabel("project", zh)]).toEqual(["实习", "项目"]);
    expect([typeLabel("intern", en), typeLabel("project", en)]).toEqual(["Internship", "Project"]);
  });

  it("shows a value it does not know as it is", () => {
    expect(typeLabel("toString", en)).toBe("toString");
  });
});

describe("STARQ_FIELDS", () => {
  it("lists the five fields in order with their labels", () => {
    expect(STARQ_FIELDS.map((field) => field.key)).toEqual(["situation", "task", "action", "result", "quantify"]);
    expect(STARQ_FIELDS.map((field) => zh(field.label))).toEqual(["情境", "任务", "行动", "结果", "数字"]);
    expect(STARQ_FIELDS.map((field) => en(field.label))).toEqual(["Situation", "Task", "Action", "Result", "Numbers"]);
  });
});

describe("experienceName", () => {
  it("joins the organisation and the title, whichever it has", () => {
    expect(experienceName({ org: "云帆数据", title: "前端工程师" }, zh)).toBe("云帆数据 · 前端工程师");
    expect(experienceName({ org: "", title: "前端工程师" }, en)).toBe("前端工程师");
  });

  it("falls back to a name in the interface language", () => {
    expect(experienceName({ org: "", title: "" }, zh)).toBe("未命名经历");
    expect(experienceName({ org: "", title: "" }, en)).toBe("Untitled experience");
  });
});

describe("highlightMentionLabel", () => {
  it("uses the title, or the position when there is none", () => {
    expect(highlightMentionLabel("首屏提速", 0, zh)).toBe("首屏提速");
    expect(highlightMentionLabel("", 1, zh)).toBe("亮点 2");
    expect(highlightMentionLabel("", 1, en)).toBe("Highlight 2");
  });
});
