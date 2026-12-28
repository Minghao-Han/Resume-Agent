// Pure helpers for the /profile page: client-side checks and the grouping of skills.
import type { Translate } from "@/lib/i18n/translate";

export type ProfileErrors = { name?: string; email?: string };

/** What must be fixed before saving. The email is optional, but a typed one has to look like an address. */
export function profileErrors(t: Translate, profile: { name: string; email: string }): ProfileErrors {
  const errors: ProfileErrors = {};
  if (profile.name.trim() === "") errors.name = t("profile.basics.nameRequired");
  const email = profile.email.trim();
  if (email !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = t("profile.basics.emailInvalid");
  return errors;
}

/** Skills by category in first-seen order; skills without one go under `uncategorized`. */
export function groupSkills<T extends { category: string }>(skills: T[], uncategorized: string): [string, T[]][] {
  const grouped = new Map<string, T[]>();
  for (const skill of skills) {
    const key = skill.category || uncategorized;
    grouped.set(key, [...(grouped.get(key) ?? []), skill]);
  }
  return [...grouped.entries()];
}
