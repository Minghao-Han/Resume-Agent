"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, CircleCheck, FileStack, LayoutTemplate, BriefcaseBusiness, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/components/I18nProvider";
import { apiGet } from "@/lib/apiClient";
import type { MessageKey } from "@/lib/i18n/translate";
import { checklistReach, homeChecklist, type HomeData } from "@/lib/homeView";
import { missingLabels } from "@/lib/settings/settingsView";

type ProfileResponse = { name?: string; email?: string; educations?: unknown[] };
type ExperienceResponse = { highlights?: unknown[] }[];


/** Loads each part on its own, so one failing request only blanks its own line. */
async function loadHomeData(): Promise<HomeData> {
  const part = <T, R>(path: string, read: (data: T) => R): Promise<R | null> => apiGet<T>(path).then(read, () => null);
  const [profile, experiences, templateCount, resumeCount, llmMissing] = await Promise.all([
    part<ProfileResponse, HomeData["profile"]>("/api/profile", (data) => ({
      name: data.name ?? "", email: data.email ?? "", educationCount: data.educations?.length ?? 0,
    })),
    part<ExperienceResponse, HomeData["experiences"]>("/api/experiences", (list) => ({
      count: list.length, highlightCount: list.reduce((sum, item) => sum + (item.highlights?.length ?? 0), 0),
    })),
    part<unknown[], number>("/api/templates", (list) => list.length),
    part<unknown[], number>("/api/resumes", (list) => list.length),
    part<{ missing?: string[] }, string[]>("/api/settings/llm", (data) => data.missing ?? []),
  ]);
  return { profile, experiences, templateCount, resumeCount, llmMissing };
}

export default function Home() {
  const [data, setData] = useState<HomeData | null>(null);
  const t = useT();

  useEffect(() => {
    let active = true;
    loadHomeData().then((loaded) => {
      if (active) setData(loaded);
    });
    return () => {
      active = false;
    };
  }, []);

  const checklist = data ? homeChecklist(data, t, (missing) => missingLabels(t, missing)) : [];
  const reached = checklistReach(checklist);
  const count = (key: MessageKey, value: number | null | undefined) => (value === null || value === undefined ? "" : t(key, { count: value }));
  const sections = [
    { href: "/experience", icon: BriefcaseBusiness, title: t("nav.experience"), meta: count("home.cards.experienceCount", data?.experiences?.count) },
    { href: "/resumes", icon: FileStack, title: t("nav.resumes"), meta: count("home.cards.resumesCount", data?.resumeCount) },
    { href: "/templates", icon: LayoutTemplate, title: t("nav.templates"), meta: count("home.cards.templatesCount", data?.templateCount) },
    { href: "/profile", icon: UserRound, title: t("nav.profile"), meta: "" },
  ];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-5 py-10 sm:px-8 sm:py-16">
        <header className="flex flex-wrap items-end justify-between gap-5 border-b border-foreground/40 pb-7">
          <h1 className="font-display text-4xl font-semibold tracking-tight">{t("home.title")}</h1>
          <Button asChild size="lg">
            <Link href="/generate">{t("home.generateTitle")} <ArrowRight /></Link>
          </Button>
        </header>

        <div className="mt-10 grid gap-8 md:grid-cols-5">
          <section className="md:col-span-2">
            <h2 className="font-display text-lg font-semibold">{t("home.readiness")}</h2>
            {data === null ? (
              <div className="mt-3 space-y-4" aria-label={t("common.loading")}>
                {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-9 w-full" />)}
              </div>
            ) : checklist.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">{t("home.loadFailed")}</p>
            ) : (
              <ul className="mt-3">
                {checklist.map((item, index) => (
                  <li key={item.text} className="relative flex items-start gap-2.5 pb-3 text-sm last:pb-0">
                    {/* The line runs down from the top and stops at the first step that is not done. */}
                    {index < reached && <span className="absolute top-5 bottom-0 left-[7.5px] w-px bg-success/50" aria-hidden />}
                    {item.done ? (
                      <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
                    ) : (
                      <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                    )}
                    <div>
                      <div className={item.done ? "" : "font-medium"}>{item.text}</div>
                      <div className="text-muted-foreground">
                        {item.hint}
                        {item.href && (
                          <>
                            {" · "}
                            <Link href={item.href} className="font-medium text-primary underline-offset-4 hover:underline">
                              {item.action}
                            </Link>
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="md:col-span-3">
            <h2 className="font-display text-lg font-semibold">{t("home.others")}</h2>
            <div className="mt-2 divide-y border-y">
              {sections.map(({ href, icon: Icon, title, meta }) => (
                <Link key={href} href={href} className="group flex items-center gap-3 px-2 py-4 hover:bg-accent focus-visible:outline-2">
                  <Icon className="size-5 text-muted-foreground" />
                  <span className="flex-1 font-medium">{title}</span>
                  <span className="text-xs text-muted-foreground">{meta}</span>
                  <ArrowRight className="size-4 text-muted-foreground group-hover:text-primary" />
                </Link>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
