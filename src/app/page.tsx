"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, CircleCheck, FileStack, LayoutTemplate, Sparkles, UserRound, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet } from "@/lib/apiClient";
import { checklistReach, homeChecklist, type HomeData } from "@/lib/homeView";
import { missingLabels } from "@/lib/settings/settingsView";

type ProfileResponse = { name?: string; email?: string; educations?: unknown[] };
type ExperienceResponse = { highlights?: unknown[] }[];

function greeting(hour: number): string {
  if (hour < 5) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 13) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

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

const count = (value: number | null | undefined, unit: string) => (value === null || value === undefined ? "" : `${value} ${unit}`);

export default function Home() {
  const [data, setData] = useState<HomeData | null>(null);
  const [hello, setHello] = useState("");

  useEffect(() => {
    let active = true;
    loadHomeData().then((loaded) => {
      if (active) setData(loaded);
    });
    // The greeting depends on the visitor's clock, so it is set after mount, not during server rendering.
    setHello(greeting(new Date().getHours()));
    return () => {
      active = false;
    };
  }, []);

  const checklist = data ? homeChecklist(data, missingLabels) : [];
  const reached = checklistReach(checklist);
  const sections = [
    { href: "/experience", icon: Sparkles, title: "经历蒸馏", desc: "粘贴一段经历原文，对话提炼成 STAR-Q 亮点。", meta: count(data?.experiences?.count, "段经历") },
    { href: "/resumes", icon: FileStack, title: "历史简历", desc: "预览、修改、下载已经保存的简历。", meta: count(data?.resumeCount, "份简历") },
    { href: "/templates", icon: LayoutTemplate, title: "模板编辑", desc: "编辑 Typst 模板，边改边看预览。", meta: count(data?.templateCount, "个模板") },
    { href: "/profile", icon: UserRound, title: "个人信息", desc: "姓名、联系方式、教育经历和技能。", meta: "" },
  ];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-8 py-12">
        <p className="h-5 text-sm text-muted-foreground">{hello}</p>
        <h1 className="mt-1 font-display text-4xl font-semibold tracking-tight">今天要投哪个岗位？</h1>
        <p className="mt-3 max-w-xl text-muted-foreground">贴一份职位描述，从你的经历库里挑出最相关的内容，生成一份针对它的简历。</p>

        <Card className="mt-8 border-primary/25 bg-gradient-to-br from-card to-accent/40">
          <CardContent className="flex items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Wand2 className="size-5" />
              </span>
              <div>
                <div className="font-display text-xl font-semibold">生成一份新简历</div>
                <p className="mt-1 text-sm text-muted-foreground">通常需要 1–2 分钟。</p>
              </div>
            </div>
            <Button asChild size="lg">
              <Link href="/generate">
                开始 <ArrowRight />
              </Link>
            </Button>
          </CardContent>
        </Card>

        <div className="mt-10 grid gap-8 md:grid-cols-5">
          <section className="md:col-span-2">
            <h2 className="font-display text-lg font-semibold">准备情况</h2>
            {data === null ? (
              <div className="mt-3 space-y-4" aria-label="加载中">
                {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-9 w-full" />)}
              </div>
            ) : checklist.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">读不到数据。去「设置」检查一下数据库是否连得上。</p>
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
            <h2 className="font-display text-lg font-semibold">其他功能</h2>
            <div className="mt-3 grid grid-cols-2 gap-3">
              {sections.map(({ href, icon: Icon, title, desc, meta }) => (
                <Link key={href} href={href} className="rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <Card className="h-full gap-2 py-4 transition-shadow hover:shadow-md">
                    <CardHeader className="px-4">
                      <CardTitle className="flex items-center gap-2 text-base">
                        <Icon className="size-4 text-primary" />
                        {title}
                      </CardTitle>
                      <CardDescription>{desc}</CardDescription>
                    </CardHeader>
                    {meta && <CardContent className="px-4 text-xs text-muted-foreground">{meta}</CardContent>}
                  </Card>
                </Link>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
