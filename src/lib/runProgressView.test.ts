import { describe, expect, it } from "vitest";
import { createTranslator } from "./i18n/translate";
import { taskTitle } from "./runProgressView";

const zh = createTranslator("zh");
const en = createTranslator("en");

describe("taskTitle", () => {
  it("names the resolver step in the interface language", () => {
    expect(taskTitle({ title: "Resolve skills", skill: "resolver" }, zh)).toBe("解析 skill");
    expect(taskTitle({ title: "Resolve skills", skill: "resolver" }, en)).toBe("Match skills");
  });

  it("distinguishes first-draft writing and layout fitting in both languages", () => {
    const write = { title: "Generate resume", skill: "generate-resume" };
    const fit = { title: "Generate resume", skill: "fit-resume" };
    expect([taskTitle(write, zh), taskTitle(fit, zh)]).toEqual(["撰写简历初稿", "调整简历排版"]);
    expect([taskTitle(write, en), taskTitle(fit, en)]).toEqual(["Write the first draft", "Fit the layout"]);
  });

  it("shows custom and unresolved titles as the planning model wrote it", () => {
    expect(taskTitle({ title: "挑选亮点", skill: "select-highlights" }, en)).toBe("挑选亮点");
    expect(taskTitle({ title: "Write the resume", skill: "" }, zh)).toBe("Write the resume");
  });
});
