// Pure display helpers of the progress panel (src/components/RunProgress.tsx).
import type { Translate } from "./i18n/translate";
import type { TaskView } from "./runView";

/** The `skill` of the framework's own step that binds skills to tasks (RESOLVER_SKILL in framework/run.ts). */
const RESOLVER_SKILL = "resolver";

/**
 * The title of a task row. The resolver step is the framework's own, so it is named in the interface
 * language; every other title was written by the planning model and is shown as it is.
 */
export function taskTitle(task: Pick<TaskView, "title" | "skill">, t: Translate): string {
  return task.skill === RESOLVER_SKILL ? t("run.panel.resolverTitle") : task.title;
}
