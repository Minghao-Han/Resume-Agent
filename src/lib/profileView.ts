// Pure helpers for the /profile page: client-side checks and the wording of its messages.
import { ApiError } from "@/lib/apiClient";

export type ProfileErrors = { name?: string; email?: string };

/** What must be fixed before saving. The email is optional, but a typed one has to look like an address. */
export function profileErrors(profile: { name: string; email: string }): ProfileErrors {
  const errors: ProfileErrors = {};
  if (profile.name.trim() === "") errors.name = "姓名会印在简历最上面，不能为空。";
  const email = profile.email.trim();
  if (email !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "邮箱格式看起来不对，检查一下有没有漏掉 @ 或后缀。";
  return errors;
}

/** Skills by category in first-seen order; skills without one go under "其他". */
export function groupSkills<T extends { category: string }>(skills: T[]): [string, T[]][] {
  const grouped = new Map<string, T[]>();
  for (const skill of skills) {
    const key = skill.category || "其他";
    grouped.set(key, [...(grouped.get(key) ?? []), skill]);
  }
  return [...grouped.entries()];
}

/** Only a server-given reason is shown as is; anything else gets a short Chinese reason. */
export function failureReason(err: unknown): string {
  const reason = err instanceof ApiError ? err.message : "服务器没有响应";
  return reason.replace(/[。.]$/, "");
}

/** A failed save: what happened, why, and that nothing typed was lost. */
export function saveFailureText(err: unknown): string {
  return `没保存上：${failureReason(err)}。你的修改还在，可以再试一次。`;
}
