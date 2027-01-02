// Pure display helpers of the progress panel (src/components/RunProgress.tsx).
import type { Translate } from "./i18n/translate";
import type { TaskView } from "./runView";

/** The `skill` of the framework's own step that binds skills to tasks (RESOLVER_SKILL in framework/run.ts). */
const RESOLVER_SKILL = "resolver";

/** Use interface labels for framework resolution and the two resume draft tasks. */
export function taskTitle(task: Pick<TaskView, "title" | "skill">, t: Translate): string {
  switch (task.skill) {
    case RESOLVER_SKILL: return t("run.panel.resolverTitle");
    case "generate-resume": return t("run.panel.writeResumeTitle");
    case "fit-resume": return t("run.panel.fitResumeTitle");
    default: return task.title;
  }
}
