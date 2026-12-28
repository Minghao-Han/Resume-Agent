import type { Locale } from "@/lib/i18n/locales";
import type { Translate } from "@/lib/i18n/translate";

/** The fields of a saved resume that name it. All of them are the user's data and are never translated. */
export type ResumeNaming = { label: string; company: string; targetRoleTag: string };

/** The name a resume goes by in the list, the header, confirm dialogs and the downloaded file. */
export function resumeTitle(resume: ResumeNaming): string {
  if (resume.company && resume.targetRoleTag) return `${resume.company}-${resume.targetRoleTag}`;
  if (resume.company || resume.targetRoleTag) return resume.company || resume.targetRoleTag;
  return resume.label;
}

/** The second line of a list row: which job the resume was written for. */
export function resumeTarget(resume: ResumeNaming, t: Translate): string {
  if (resume.company && resume.targetRoleTag) return `${resume.company} · ${resume.targetRoleTag}`;
  return resume.company || resume.targetRoleTag || t("resumes.noTarget");
}

export function matchesResumeQuery(resume: ResumeNaming, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${resumeTitle(resume)}\n${resume.label}\n${resume.company}\n${resume.targetRoleTag}`.toLowerCase().includes(needle);
}

const INTL_LOCALE: Record<Locale, string> = { zh: "zh-CN", en: "en-US" };

export type ResumeDateFormat = {
  /** Month and day, for a list row: "12/24". */
  short: (iso: string) => string;
  /** Date and time, for the header: "2026年12月24日 20:10" / "Dec 24, 2026, 8:10 PM". */
  full: (iso: string) => string;
};

const dateFormats = new Map<Locale, ResumeDateFormat>();

/** Date formatting in the interface language. The formatters are built once per language. */
export function resumeDateFormat(locale: Locale): ResumeDateFormat {
  let format = dateFormats.get(locale);
  if (!format) {
    const short = new Intl.DateTimeFormat(INTL_LOCALE[locale], { month: "numeric", day: "numeric" });
    const full = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: "medium", timeStyle: "short" });
    format = { short: (iso) => short.format(new Date(iso)), full: (iso) => full.format(new Date(iso)) };
    dateFormats.set(locale, format);
  }
  return format;
}

/** The header's second line: when the resume was generated and, once the preview has compiled, how many pages it has. */
export function generatedLine(t: Translate, createdAt: string, pageCount: number | null): string {
  const date = resumeDateFormat(t.locale).full(createdAt);
  return pageCount ? t("resumes.header.generatedWithPages", { date, count: pageCount }) : t("resumes.header.generated", { date });
}
