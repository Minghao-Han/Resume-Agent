/** A run and its progress, shared by every page that starts one (RunProgress, run results in a conversation). */
export const run = {
  /** The status line of the progress panel. */
  phase: {
    planning: "正在规划…",
    resolving: "正在匹配 skill…",
    running: "执行中",
    succeeded: "已完成",
    failed: "运行失败",
  },
  /** One task of the progress panel. */
  task: {
    status: { pending: "等待", running: "进行中", succeeded: "完成", failed: "失败", skipped: "已跳过" },
    /** Which of the three models of the settings page a task runs on. */
    tier: { fast: "快速模型", standard: "标准模型", strong: "强模型" },
    usage: "{seconds} 秒 · 输入 {input} / 输出 {output}",
  },
  /** The message a failed run leaves in a conversation and in a toast. `reason` is the text of its error. */
  result: {
    failed: "运行失败：{reason}",
    failedUnknown: "运行失败：未知原因",
  },
  /** The progress panel (src/components/RunProgress.tsx). */
  panel: {
    fromCache: "流程来自缓存",
    /** How many tasks have ended out of the plan. */
    progress: "{finished} / {total}",
    progressLabel: "任务进度",
    stayHint: "请勿离开页面（离开不会停止运行，但本次结果会丢失）",
    connectionLost: "连接中断，以下是中断前的进度",
    /** The badge of a task whose skill was written for this run. */
    generatedSkill: "新生成",
    /** The title of the step that binds skills to tasks; every other title comes from the planning model. */
    resolverTitle: "解析 skill",
  },
  /** The steps listed under an expanded task. */
  entry: {
    thinking: "思考",
    /** `{tool}` is where the tool's name goes, shown as code. */
    toolCall: "调用 {tool}",
    result: "结果",
  },
};
