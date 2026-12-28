import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/apiClient";
import { failureReason, groupSkills, profileErrors, saveFailureText } from "./profileView";

describe("profileErrors", () => {
  it("accepts a name with an empty or well-formed email", () => {
    expect(profileErrors({ name: "张明", email: "" })).toEqual({});
    expect(profileErrors({ name: "张明", email: " zhangming@example.com " })).toEqual({});
  });

  it("requires a name", () => {
    expect(profileErrors({ name: "  ", email: "" }).name).toContain("不能为空");
  });

  it("refuses an email without @ or a suffix", () => {
    expect(profileErrors({ name: "张明", email: "zhangming" }).email).toContain("邮箱格式");
    expect(profileErrors({ name: "张明", email: "a@b" }).email).toContain("邮箱格式");
  });
});

describe("groupSkills", () => {
  it("groups by category and files uncategorised skills under 其他", () => {
    const skills = [{ name: "TS", category: "语言" }, { name: "组件库", category: "" }, { name: "Python", category: "语言" }];
    expect(groupSkills(skills)).toEqual([["语言", [skills[0], skills[2]]], ["其他", [skills[1]]]]);
  });
});

describe("failure messages", () => {
  it("keeps a server reason without doubling its full stop", () => {
    expect(saveFailureText(new ApiError("请求失败（状态码 500）。"))).toBe("没保存上：请求失败（状态码 500）。你的修改还在，可以再试一次。");
  });

  it("hides a raw network error behind a short reason", () => {
    expect(failureReason(new TypeError("fetch failed"))).toBe("服务器没有响应");
  });
});
