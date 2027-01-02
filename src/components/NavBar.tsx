"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { cn } from "cn";
import { FileText, Moon, Sun } from "lucide-react";
import { AssistantDrawer } from "@/components/AssistantDrawer";
import { UNSAVED_CONFIRM, useConfirm } from "@/components/ConfirmDialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/components/I18nProvider";
import { apiGet } from "@/lib/apiClient";
import type { MessageKey } from "@/lib/i18n/translate";
import { LLM_SETTINGS_SAVED_EVENT, needsSettingsReminder } from "@/lib/settings/settingsView";
import { setDarkMode } from "@/lib/theme";
import { useUnsavedChanges } from "@/lib/unsavedChanges";
import { useIsDarkMode } from "@/lib/useIsDarkMode";

const LINKS: { href: string; label: MessageKey }[] = [
  { href: "/experience", label: "nav.experience" },
  { href: "/generate", label: "nav.generate" },
  { href: "/resumes", label: "nav.resumes" },
  { href: "/templates", label: "nav.templates" },
  { href: "/profile", label: "nav.profile" },
  { href: "/settings", label: "nav.settings" },
];

const SETTINGS_HREF = "/settings";

export function NavBar() {
  const pathname = usePathname();
  const router = useRouter();
  const confirm = useConfirm();
  const dark = useIsDarkMode();
  const t = useT();
  const settingsReminder = t("nav.settingsReminder");
  const { isDirty } = useUnsavedChanges();
  const [settingsIncomplete, setSettingsIncomplete] = useState(false);

  // Refresh the reminder on mount, on every page change and after the settings page saves.
  useEffect(() => {
    let active = true;
    let latest = 0;
    function refresh() {
      const request = ++latest;
      const apply = (value: boolean) => {
        if (active && request === latest) setSettingsIncomplete(value);
      };
      apiGet<unknown>("/api/settings/llm").then((data) => apply(needsSettingsReminder(data)), () => apply(false));
    }
    refresh();
    window.addEventListener(LLM_SETTINGS_SAVED_EVENT, refresh);
    return () => {
      active = false;
      window.removeEventListener(LLM_SETTINGS_SAVED_EVENT, refresh);
    };
  }, [pathname]);

  async function go(href: string) {
    if (href === pathname) return;
    if (isDirty && !(await confirm(UNSAVED_CONFIRM))) return;
    router.push(href);
  }

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 border-b bg-background px-4 py-2 md:flex-nowrap md:px-6">
      <button type="button" onClick={() => go("/")} className="flex items-center gap-2 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <FileText className="size-4" />
        </span>
        <span className="font-display text-lg font-semibold tracking-wide">Resume Tailor</span>
      </button>
      <nav className="order-last flex w-full items-center gap-1 overflow-x-auto whitespace-nowrap text-sm md:order-none md:w-auto">
        {LINKS.map((link) => {
          const active = pathname?.startsWith(link.href);
          const reminder = link.href === SETTINGS_HREF && settingsIncomplete;
          const item = (
            <button
              key={link.href}
              type="button"
              onClick={() => go(link.href)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative shrink-0 rounded-sm px-3 py-1.5 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
                active && "bg-accent font-medium text-accent-foreground",
              )}
            >
              {t(link.label)}
              {reminder && <span aria-label={settingsReminder} className="absolute top-1 right-1 size-1.5 rounded-full bg-warning" />}
            </button>
          );
          if (!reminder) return item;
          return (
            <Tooltip key={link.href}>
              <TooltipTrigger asChild>{item}</TooltipTrigger>
              <TooltipContent>{settingsReminder}</TooltipContent>
            </Tooltip>
          );
        })}
      </nav>
      <div className="ml-auto flex items-center gap-2">
        <AssistantDrawer />
        <button
          type="button"
          onClick={() => setDarkMode(!dark)}
          aria-label={dark ? t("nav.toLight") : t("nav.toDark")}
          className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
      </div>
    </header>
  );
}
