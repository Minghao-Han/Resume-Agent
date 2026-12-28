/** The /experience page. */
export const experience = {
  /** The highlight-distilling run and its conversation (src/lib/experienceDistill.ts). */
  distill: {
    /** The live line while highlights are being distilled from the raw text. */
    extracting: "正在提炼亮点…",
    /** The assistant message of a turn whose model reply was empty. */
    defaultReply: "已更新亮点。",
  },
  /** How an experience with neither organisation nor title is named. */
  unnamed: "未命名经历",
  /** Labels of the stored `type` values. */
  type: {
    intern: "实习",
    project: "项目",
  },
  /** The list of saved experiences on the left. */
  list: {
    title: "经历库",
    new: "新建",
    /** `{reason}` is an error message that is already a full sentence. */
    loadFailed: "经历列表没读出来：{reason}",
    empty: "还没有经历。填好右边的表单并保存，它就会出现在这里。",
    noTitle: "还没填标题",
    highlightCount: "{count} 条亮点",
    notDistilled: "未提炼",
  },
  /** The fields of the experience being edited. */
  form: {
    loading: "正在读取这段经历",
    org: "公司 / 项目",
    orgPlaceholder: "如：云帆数据",
    title: "职位 / 角色",
    titlePlaceholder: "如：前端工程师",
    type: "类型",
    start: "开始",
    startPlaceholder: "2025-06",
    end: "结束",
    endPlaceholder: "2025-08",
    location: "地点",
    locationPlaceholder: "如：Pittsburgh, PA 或 Wuhan, China",
    raw: "经历原文",
    rawPlaceholder: "想到什么写什么：做了什么、为什么做、结果怎样、有没有数字。一段里可以有好几件事。",
    rawHint: "不用整理格式。你已经写好的简历句子会原样保留。",
    /** The same hint once there are highlights that distilling again would replace. */
    rawHintReplace: "不用整理格式。你已经写好的简历句子会原样保留。重新提炼会替换下面现有的亮点。",
    distill: "提炼亮点",
    distillAgain: "重新提炼",
    distilling: "提炼中…",
  },
  /** The highlights section under the form. */
  highlights: {
    title: "亮点",
    /** Beside the section title. */
    count: "{count} 条",
    missingNumbers: "{count} 条缺数字",
    add: "手动添加",
    emptyTitle: "还没有亮点",
    emptyHint: "在上面贴好原文，点「提炼亮点」；也可以自己手动添加。",
  },
  /** One highlight card. */
  highlight: {
    unnamed: "未命名亮点",
    /** The name of an untitled highlight inside another sentence. */
    unnamedShort: "未命名",
    /** How an untitled highlight is named in the chat's @ list. */
    mentionFallback: "亮点 {number}",
    noNumbers: "缺数字",
    noBullet: "还没有简历要点",
    title: "标题",
    bullet: "简历要点",
    bulletHint: "· 会直接写进简历的那句话",
    /** The STAR-Q fields: the label, and the lighter note shown after it. */
    fields: {
      situation: { label: "情境", hint: "Situation" },
      task: { label: "任务", hint: "Task" },
      action: { label: "行动", hint: "Action" },
      result: { label: "结果", hint: "Result" },
      quantify: { label: "数字", hint: "Quantify" },
    },
    numbersHint: "这里还没有数字。有的话补上，简历会更有说服力；没有就空着，模型不会替你编。",
    tags: "标签",
    tagPlaceholder: "输入后按回车添加",
    removeTag: "移除标签 {tag}",
    askModel: "让模型改这条",
    remove: "删除",
  },
  /** The bar under the form. */
  footer: {
    delete: "删除这段经历",
    dirty: "有未保存的修改",
    saved: "所有修改已保存",
    fresh: "新经历，还没有内容",
    save: "保存",
    saving: "保存中…",
  },
  /** The conversation column on the right. */
  chat: {
    title: "和模型一起改",
    clear: "清空对话",
    placeholder: "继续对话，调整提炼结果…",
    emptyHint: "提炼之后，模型会在这里问你缺的数字和需要确认的地方。你也可以直接让它改某一条亮点。",
  },
  clearConfirm: {
    title: "清空这段对话？",
    description: "已经提炼出的亮点不会删除，但模型会忘掉之前聊过的内容。",
    confirm: "清空对话",
    cancel: "保留",
  },
  deleteConfirm: {
    title: "删除「{name}」？",
    description: "这段经历和它的 {count} 条亮点都会删除，不能恢复。已经生成的简历不受影响。",
    confirm: "删除经历",
    cancel: "保留",
  },
  /** In the toasts with `{reason}`, it is an error message that is already a full sentence. */
  toast: {
    loadFailed: "没读出这段经历：{reason}可以再点一次试试。",
    highlightRemoved: "已删除亮点「{title}」",
    highlightRemovedHint: "保存之后才会真正删除。",
    undo: "撤销",
    saved: "已保存「{name}」",
    savedWithHighlights: "{count} 条亮点，生成简历时可以选用。",
    savedNoHighlights: "还没有亮点：贴上原文点「提炼亮点」，或手动添加。",
    saveFailed: "没保存上：{reason}你的修改还在，可以再试一次。",
    deleteFailed: "没删掉：{reason}这段经历还在，可以再试一次。",
    deleted: "已删除「{name}」",
  },
};
