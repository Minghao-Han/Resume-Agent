"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { apiGet } from "@/lib/apiClient";
import { useUnsavedChanges, UNSAVED_CHANGES_MESSAGE } from "@/lib/unsavedChanges";
import { LLM_SETTINGS_SAVED_EVENT, needsSettingsReminder } from "@/lib/settings/settingsView";

const LINKS = [
  { href: "/experience", label: "经历蒸馏" },
  { href: "/generate", label: "生成简历" },
  { href: "/resumes", label: "历史简历" },
  { href: "/templates", label: "模板编辑" },
  { href: "/profile", label: "个人信息" },
  { href: "/settings", label: "设置" },
];

const SETTINGS_HREF = "/settings";

export function NavBar() {
  const pathname = usePathname();
  const router = useRouter();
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

  function go(href: string) {
    if (href === pathname) return;
    if (isDirty && !confirm(UNSAVED_CHANGES_MESSAGE)) return;
    router.push(href);
  }

  return (
    <nav className="flex items-center gap-1 border-b border-neutral-200 px-4 py-2 dark:border-neutral-800">
      <button
        type="button"
        onClick={() => go("/")}
        className="mr-4 text-sm font-semibold hover:opacity-70"
      >
        Resume Tailor
      </button>
      {LINKS.map((link) => {
        const active = pathname?.startsWith(link.href);
        const reminder = link.href === SETTINGS_HREF && settingsIncomplete;
        return (
          <button
            key={link.href}
            type="button"
            onClick={() => go(link.href)}
            title={reminder ? "模型配置不完整" : undefined}
            className={`relative rounded px-3 py-1.5 text-sm ${
              active
                ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                : "hover:bg-black/5 dark:hover:bg-white/10"
            }`}
          >
            {link.label}
            {reminder && (
              <span aria-label="模型配置不完整" className="absolute right-1 top-1 h-2 w-2 rounded-full bg-red-500" />
            )}
          </button>
        );
      })}
    </nav>
  );
}
