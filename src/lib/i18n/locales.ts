// Shared by server and browser: no server-only imports.

export const LOCALES = ["zh", "en"] as const;
export type Locale = (typeof LOCALES)[number];

/** The language of a browser that has not chosen one in Settings. */
export const DEFAULT_LOCALE: Locale = "en";

/** The cookie that remembers the interface language; the server reads it to render in that language. */
export const LOCALE_COOKIE = "locale";

/** Each language's own name, for the language switch. */
export const LOCALE_NAMES: Record<Locale, string> = { zh: "中文", en: "English" };

/** The value of <html lang> for each locale. */
export const HTML_LANG: Record<Locale, string> = { zh: "zh-CN", en: "en" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** The language to use: the choice saved in Settings when there is one, otherwise the default. */
export function resolveLocale(saved: string | null | undefined): Locale {
  return isLocale(saved) ? saved : DEFAULT_LOCALE;
}
