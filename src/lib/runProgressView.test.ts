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

  it("shows every other title as the planning model wrote it", () => {
    expect(taskTitle({ title: "挑选亮点", skill: "select-highlights" }, en)).toBe("挑选亮点");
    expect(taskTitle({ title: "Write the resume", skill: "" }, zh)).toBe("Write the resume");
  });
});
