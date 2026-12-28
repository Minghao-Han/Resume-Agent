import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { cookies } from "next/headers";
import "./globals.css";
import { I18nProvider } from "@/components/I18nProvider";
import { HTML_LANG, LOCALE_COOKIE, resolveLocale } from "@/lib/i18n/locales";
import { createTranslator } from "@/lib/i18n/translate";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { NavBar } from "@/components/NavBar";
import { ToastHost } from "@/components/ToastHost";
import { TooltipProvider } from "@/components/ui/tooltip";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { UnsavedChangesProvider } from "@/lib/unsavedChanges";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** The interface language of this request: the choice saved in Settings, otherwise the default. */
async function requestLocale() {
  return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
}

export async function generateMetadata(): Promise<Metadata> {
  const t = createTranslator(await requestLocale());
  return { title: t("common.appName"), description: t("common.appDescription") };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await requestLocale();
  return (
    <html
      lang={HTML_LANG[locale]}
      className={`${geistSans.variable} ${geistMono.variable} h-dvh overflow-hidden antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Applies a saved dark-mode choice before first paint; the class it adds is why <html> suppresses the hydration warning. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="flex h-full flex-col overflow-hidden">
        <I18nProvider initialLocale={locale}>
        <TooltipProvider>
          <ConfirmProvider>
            <UnsavedChangesProvider>
              <NavBar />
              <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
            </UnsavedChangesProvider>
          </ConfirmProvider>
        </TooltipProvider>
        <ToastHost />
        </I18nProvider>
      </body>
    </html>
  );
}
