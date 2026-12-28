/** The conversation panel and the run activity shown inside it (ChatPanel, InlineActivity). */
export const chat = {
  /** The conversation panel itself (ChatPanel). */
  panel: {
    /** Shown in an empty conversation when the page gives no text of its own. */
    empty: "说点什么开始对话…",
    /** Shown while a turn runs when the page gives no activity line of its own. */
    pending: "正在思考…请留在这个页面",
    /** The input's placeholder when "@" can pick an item; `{placeholder}` is the page's own placeholder. */
    mentionPlaceholder: "{placeholder}（输入 @ 可指定操作对象）",
    mentionOnlyPlaceholder: "（输入 @ 可指定操作对象）",
    inputLabel: "消息",
    send: "发送",
  },
  /** The notice shown when a turn did not run because the model is not configured. */
  modelMissing: {
    /** `{missing}` is the list of missing settings; `{settings}` is replaced by a link to the settings page. */
    notice: "还没配好模型（缺少：{missing}），这一轮没有运行。{settings}",
    settingsLink: "去设置",
  },
  /** The inline run activity: the live line, the step rows and the summary line (src/lib/inlineActivity.ts). */
  activity: {
    starting: "正在启动…",
    thinking: "正在思考…",
    /** A tool the page has no wording for. */
    tool: "调用 {tool}",
    toolLive: "正在调用 {tool}…",
    submitResult: "提交结果",
    submitResultLive: "正在整理结果…",
    /** Beside the live line. */
    stayHint: "请留在这个页面",
    /** After the label of a tool call that failed. */
    toolFailed: "· 出错",
    args: "参数",
    result: "结果",
    emptyResult: "（空）",
    noArgs: "（无参数）",
    noSteps: "还没有步骤",
    /** The parts of a finished run's summary line, joined by " · ". */
    summary: {
      succeeded: "已完成",
      failed: "失败",
      connectionLost: "连接中断",
      steps: "{count} 步",
      seconds: "{count} 秒",
    },
  },
};
