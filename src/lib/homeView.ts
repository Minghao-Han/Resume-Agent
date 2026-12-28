/** What the home page needs from the app's data; `null` for a part that could not be loaded. */
export type HomeData = {
  profile: { name: string; email: string; educationCount: number } | null;
  experiences: { count: number; highlightCount: number } | null;
  templateCount: number | null;
  resumeCount: number | null;
  /** Names of the missing model settings (empty when complete). */
  llmMissing: string[] | null;
};

export type ChecklistItem = {
  done: boolean;
  text: string;
  hint: string;
  /** Where to go to finish this step; absent when it is done. */
  href?: string;
  action?: string;
};

/**
 * The "准备情况" list: what generating a resume needs, in the order a new user would set it up.
 * A part that failed to load is left out, so the list never claims something is missing when it
 * merely could not be read.
 */
export function homeChecklist(data: HomeData, missingText: (missing: string[]) => string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  if (data.profile) {
    const filled = data.profile.name.trim() !== "" && data.profile.email.trim() !== "";
    items.push(filled
      ? { done: true, text: "个人信息已填写", hint: data.profile.educationCount > 0 ? `${data.profile.educationCount} 段教育经历` : "还没有教育经历" }
      : { done: false, text: "个人信息还没填完", hint: "至少需要姓名和邮箱", href: "/profile", action: "去填写" });
  }
  if (data.experiences) {
    const { count, highlightCount } = data.experiences;
    items.push(highlightCount > 0
      ? { done: true, text: `经历库里有 ${count} 段经历、${highlightCount} 条亮点`, hint: "生成简历时从这里挑选内容" }
      : { done: false, text: count > 0 ? "经历还没有提炼出亮点" : "经历库还是空的", hint: "简历的内容都来自这里", href: "/experience", action: count > 0 ? "去提炼" : "去添加" });
  }
  if (data.templateCount !== null) {
    items.push(data.templateCount > 0
      ? { done: true, text: `有 ${data.templateCount} 个简历模板`, hint: "生成时可以选择" }
      : { done: false, text: "还没有简历模板", hint: "模板决定简历的版式", href: "/templates", action: "去创建" });
  }
  if (data.llmMissing) {
    items.push(data.llmMissing.length === 0
      ? { done: true, text: "模型已配置", hint: "提炼经历和生成简历都会用到" }
      : { done: false, text: "模型还没配置完", hint: `缺 ${missingText(data.llmMissing)}`, href: "/settings", action: "去填写" });
  }
  return items;
}

/** Index of the step the progress line ends at: the first open one, or the last when all are done. */
export function checklistReach(items: ChecklistItem[]): number {
  const firstOpen = items.findIndex((item) => !item.done);
  return firstOpen === -1 ? items.length - 1 : firstOpen;
}
