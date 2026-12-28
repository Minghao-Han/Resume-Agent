import { describe, expect, it } from "vitest";
import { createTranslator } from "@/lib/i18n/translate";

const t = createTranslator("zh");
import { checklistReach, homeChecklist, type HomeData } from "./homeView";

const ready: HomeData = {
  profile: { name: "张明", email: "a@b.co", educationCount: 2 },
  experiences: { count: 6, highlightCount: 17 },
  templateCount: 2,
  resumeCount: 4,
  llmMissing: [],
};
const join = (missing: string[]) => missing.join("、");

describe("homeChecklist", () => {
  it("marks every step done when everything is set up", () => {
    const items = homeChecklist(ready, t, join);
    expect(items.map((item) => item.done)).toEqual([true, true, true, true]);
    expect(items[1].text).toBe("经历库里有 6 段经历、17 条亮点");
    expect(checklistReach(items)).toBe(3);
  });

  it("points an open step at the page that finishes it", () => {
    const items = homeChecklist({ ...ready, llmMissing: ["LLM_API_KEY"] }, t, () => "API 密钥");
    expect(items[3]).toEqual({ done: false, text: "模型还没配置完", hint: "缺 API 密钥", href: "/settings", action: "去填写" });
    expect(checklistReach(items)).toBe(3);
  });

  it("tells an empty experience library from one that has no highlights yet", () => {
    const empty = homeChecklist({ ...ready, experiences: { count: 0, highlightCount: 0 } }, t, join)[1];
    const raw = homeChecklist({ ...ready, experiences: { count: 2, highlightCount: 0 } }, t, join)[1];
    expect([empty.text, empty.action]).toEqual(["经历库还是空的", "去添加"]);
    expect([raw.text, raw.action]).toEqual(["经历还没有提炼出亮点", "去提炼"]);
  });

  it("stops the line at the first open step", () => {
    const items = homeChecklist({ ...ready, profile: { name: "", email: "", educationCount: 0 }, templateCount: 0 }, t, join);
    expect(checklistReach(items)).toBe(0);
  });

  it("leaves out a part that could not be loaded instead of calling it missing", () => {
    const items = homeChecklist({ ...ready, experiences: null, llmMissing: null }, t, join);
    expect(items.map((item) => item.text)).toEqual(["个人信息已填写", "有 2 个简历模板"]);
  });
});
