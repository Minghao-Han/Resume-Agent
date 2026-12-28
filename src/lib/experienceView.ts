// Pure wording logic of the /experience page: how stored values are named in the interface language.
import type { MessageKey, Translate } from "./i18n/translate";

export type ExperienceType = "intern" | "project";

const TYPE_LABELS: Record<ExperienceType, MessageKey> = { intern: "experience.type.intern", project: "experience.type.project" };

/** The label of a stored `type` value; a value the page does not know is shown as it is. */
export function typeLabel(type: string, t: Translate): string {
  return Object.hasOwn(TYPE_LABELS, type) ? t(TYPE_LABELS[type as ExperienceType]) : type;
}

export type StarQKey = "situation" | "task" | "action" | "result" | "quantify";

/** The STAR-Q fields of a highlight in display order, each with its label and the lighter note after it. */
export const STARQ_FIELDS: { key: StarQKey; label: MessageKey; hint: MessageKey }[] = [
  { key: "situation", label: "experience.highlight.fields.situation.label", hint: "experience.highlight.fields.situation.hint" },
  { key: "task", label: "experience.highlight.fields.task.label", hint: "experience.highlight.fields.task.hint" },
  { key: "action", label: "experience.highlight.fields.action.label", hint: "experience.highlight.fields.action.hint" },
  { key: "result", label: "experience.highlight.fields.result.label", hint: "experience.highlight.fields.result.hint" },
  { key: "quantify", label: "experience.highlight.fields.quantify.label", hint: "experience.highlight.fields.quantify.hint" },
];

/** How an experience is named in toasts and dialogs: "org · title", whichever of them it has. */
export function experienceName(experience: { org: string; title: string }, t: Translate): string {
  return [experience.org, experience.title].filter(Boolean).join(" · ") || t("experience.unnamed");
}

/** How a highlight is named in the chat's @ list: its title, or its position when it has none. */
export function highlightMentionLabel(title: string, index: number, t: Translate): string {
  return title || t("experience.highlight.mentionFallback", { number: index + 1 });
}
