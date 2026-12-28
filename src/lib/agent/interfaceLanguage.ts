// The interface language of a request, as the run input field the skills read (`language`).
import { LOCALE_COOKIE, resolveLocale, type Locale } from "@/lib/i18n/locales";

/** The English name of each interface language: what a skill is told to write user-visible text in. */
const LANGUAGE_NAMES = { zh: "Chinese", en: "English" } as const satisfies Record<Locale, string>;

export type InterfaceLanguage = (typeof LANGUAGE_NAMES)[Locale];

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * The language the page that sent `request` is shown in: its locale cookie, otherwise the
 * default language (the same rule the layout renders by).
 */
export function interfaceLanguage(request: Request): InterfaceLanguage {
  const saved = cookieValue(request.headers.get("cookie"), LOCALE_COOKIE);
  return LANGUAGE_NAMES[resolveLocale(saved)];
}
