import { describe, it, expect } from "vitest";
import { createTranslator } from "@/lib/i18n/translate";
import { groupSkills, profileErrors } from "./profileView";

const t = createTranslator("zh");

describe("profileErrors", () => {
  it("accepts a name with an empty or well-formed email", () => {
    expect(profileErrors(t, { name: "张明", email: "" })).toEqual({});
    expect(profileErrors(t, { name: "张明", email: " zhangming@example.com " })).toEqual({});
  });

  it("requires a name", () => {
    expect(profileErrors(t, { name: "  ", email: "" }).name).toContain("不能为空");
  });

  it("refuses an email without @ or a suffix", () => {
    expect(profileErrors(t, { name: "张明", email: "zhangming" }).email).toContain("邮箱格式");
    expect(profileErrors(t, { name: "张明", email: "a@b" }).email).toContain("邮箱格式");
  });

  it("words the problems in the interface language", () => {
    expect(profileErrors(createTranslator("en"), { name: "", email: "x" })).toEqual({
      name: "Enter a name. It goes at the top of the resume.",
      email: "This doesn't look like an email address. Check for a missing @ or domain.",
    });
  });
});

describe("groupSkills", () => {
  it("groups by category and files uncategorised skills under the given heading", () => {
    const skills = [{ name: "TS", category: "语言" }, { name: "组件库", category: "" }, { name: "Python", category: "语言" }];
    expect(groupSkills(skills, "其他")).toEqual([["语言", [skills[0], skills[2]]], ["其他", [skills[1]]]]);
  });
});
