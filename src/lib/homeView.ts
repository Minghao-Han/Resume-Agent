import type { Messages } from "@/lib/i18n/messages/zh";
import type { MessageParams, Translate } from "@/lib/i18n/translate";

/** What the home page needs from the app's data; `null` for a part that could not be loaded. */
export type HomeData = {
  profile: { name: string; email: string; educationCount: number } | null;
  experiences: { count: number; highlightCount: number } | null;
  templateCount: number | null;
  resumeCount: number | null;
  /** Names of the missing model settings (empty when complete). */
  llmMissing: string[] | null;
};

export type ChecklistItem = {
  done: boolean;
  text: string;
  hint: string;
  /** Where to go to finish this step; absent when it is done. */
  href?: string;
  action?: string;
};

/**
 * The readiness list: what generating a resume needs, in the order a new user would set it up.
 * A part that failed to load is left out, so the list never claims something is missing when it
 * merely could not be read.
 */
export function homeChecklist(data: HomeData, t: Translate, missingText: (missing: string[]) => string): ChecklistItem[] {
  const c = (key: keyof Messages["home"]["checklist"], params?: MessageParams) => t(`home.checklist.${key}`, params);
  const items: ChecklistItem[] = [];
  if (data.profile) {
    const filled = data.profile.name.trim() !== "" && data.profile.email.trim() !== "";
    const educations = data.profile.educationCount;
    items.push(filled
      ? { done: true, text: c("profileDone"), hint: educations > 0 ? c("educationCount", { count: educations }) : c("noEducation") }
      : { done: false, text: c("profileOpen"), hint: c("profileHint"), href: "/profile", action: c("fill") });
  }
  if (data.experiences) {
    const { count, highlightCount } = data.experiences;
    items.push(highlightCount > 0
      ? { done: true, text: c("experiencesDone", { count, highlights: highlightCount }), hint: c("experiencesHint") }
      : { done: false, text: count > 0 ? c("noHighlights") : c("noExperiences"), hint: c("experiencesOpenHint"), href: "/experience", action: count > 0 ? c("distill") : c("add") });
  }
  if (data.templateCount !== null) {
    items.push(data.templateCount > 0
      ? { done: true, text: c("templatesDone", { count: data.templateCount }), hint: c("templatesHint") }
      : { done: false, text: c("noTemplates"), hint: c("noTemplatesHint"), href: "/templates", action: c("create") });
  }
  if (data.llmMissing) {
    items.push(data.llmMissing.length === 0
      ? { done: true, text: c("modelDone"), hint: c("modelHint") }
      : { done: false, text: c("modelOpen"), hint: c("modelMissing", { missing: missingText(data.llmMissing) }), href: "/settings", action: c("fill") });
  }
  return items;
}

/** Index of the step the progress line ends at: the first open one, or the last when all are done. */
export function checklistReach(items: ChecklistItem[]): number {
  const firstOpen = items.findIndex((item) => !item.done);
  return firstOpen === -1 ? items.length - 1 : firstOpen;
}
