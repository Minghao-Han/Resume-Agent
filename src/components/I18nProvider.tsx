"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/apiClient";
import { errorInfo, errorText, type ErrorInfo } from "@/lib/errors";
import { HTML_LANG, LOCALE_COOKIE, type Locale } from "@/lib/i18n/locales";
import { createTranslator, type Translate } from "@/lib/i18n/translate";

type I18n = { locale: Locale; t: Translate; setLocale: (locale: Locale) => void };

const I18nContext = createContext<I18n | null>(null);

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Holds the interface language. `initialLocale` is what the server rendered with (from the cookie). */
export function I18nProvider({ initialLocale, children }: { initialLocale: Locale; children: ReactNode }) {
  const [locale, setLocaleState] = useState(initialLocale);

  const setLocale = useCallback((next: Locale) => {
    // The cookie is what the server reads on the next load; the state switches this page at once.
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
    document.documentElement.lang = HTML_LANG[next];
    setLocaleState(next);
  }, []);

  const value = useMemo(() => ({ locale, t: createTranslator(locale), setLocale }), [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}

/** `t("nav.settings")`: the message in the interface language. */
export function useT(): Translate {
  return useI18n().t;
}

/** The ErrorInfo of anything a page catches: the server's code for an ApiError, otherwise NETWORK_ERROR. */
export function caughtErrorInfo(err: unknown): ErrorInfo {
  return err instanceof ApiError ? err.info : errorInfo("NETWORK_ERROR");
}

/** The text, in the interface language, of anything a page catches. */
export function caughtErrorText(t: Translate, err: unknown): string {
  return errorText(t, caughtErrorInfo(err));
}
