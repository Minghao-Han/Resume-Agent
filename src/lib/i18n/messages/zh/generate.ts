/** The /generate page. */
export const generate = {
  /** What a finished run adds to the conversation (src/lib/generatePageView.ts resultMessage). */
  result: {
    /** Shown when the model gave no explanation and there are no notes. */
    done: "已生成简历。",
  },
  /** Notes the server attaches to a generated resume (GenerationNote.key); shown after the model's explanation. */
  notes: {
    /** `issues`: the reviewer model's findings, one "- …" line each. */
    reviewIssues: "检查发现的问题：\n{issues}",
    reviewSkipped: "已跳过检查结果（流程里没有成功的 review-resume 任务）。",
    reviewFailed: "整理检查结果出错：{detail}",
    /** `errors`: the compiler's messages, joined by the clause separator. */
    overPageLimit: "已生成可下载草稿，仍有 {count} 页。",
    compileFailed: "最终源码未能编译：{errors}",
    compileCheckFailed: "编译检查出错：{detail}",
    /** One line of `issues`. */
    issueLine: "- {issue}",
  },
  /** The parts of the usage line under the preview, joined by " · ". */
  usage: {
    duration: "{seconds} 秒",
    tokens: "tokens input {input} / output {output}",
    pages: "{count} 页",
    fill: "{percent}%",
  },
  /** The heading of the left column and the switch between the conversation and the source editor. */
  header: {
    title: "生成简历",
    subtitle: "贴上职位描述，选一个模板，剩下的交给模型。",
    backToChat: "返回对话",
    editSource: "编辑 Typst 源码",
  },
  template: {
    label: "模板",
    /** One entry of the selector for the default template; `name` is the template's own name. */
    defaultOption: "{name}（默认）",
    placeholderEmpty: "还没有模板",
    placeholderFailed: "模板没加载出来",
    /** `reason` is the text of the error, already a full sentence. The retry button follows. */
    loadFailed: "模板没加载出来：{reason}",
    /** `{templates}` is where the link to the templates page goes; its text is `nav.templates`. */
    none: "还没有可用的简历模板。先去{templates}创建一个，再回来生成。",
  },
  jd: {
    label: "职位描述",
    placeholder: "粘贴职位描述的全文，或者贴一个职位链接（以 http(s):// 开头）",
    hintEmpty: "内容越完整，挑选的经历越贴合。",
    hintUrl: "会当作职位链接去读取；打不开的话请直接粘贴正文。",
    length: "{count} 字",
  },
  /** Shown when the server refuses to start because model settings are missing. */
  configMissing: {
    /** `missing`: the names of the missing settings; `{settings}` is where the link `configMissing.link` goes. */
    text: "模型配置不完整（缺少：{missing}）。{settings}补全后再点生成。",
    link: "去设置",
  },
  actions: {
    generate: "生成简历",
    regenerate: "重新生成",
    generating: "生成中…",
    downloadPdf: "下载 PDF",
    save: "保存",
    saving: "保存中…",
  },
  /** Asked before a new generation replaces an unsaved resume. */
  regenerateConfirm: {
    title: "当前这份简历还没保存",
    description: "重新生成会替换掉它，包括你通过对话做的修改。这一步无法撤销。",
    confirm: "放弃并重新生成",
    cancel: "继续编辑",
  },
  /** The conversation under the progress panel: the input's placeholder, also shown while there is no message. */
  chat: {
    placeholderRefine: "继续对话调整简历…",
    placeholderBeforeFirst: "先生成一次简历，之后可以继续对话调整",
  },
  /** The bar above the preview. */
  resume: {
    nameLabel: "简历名称",
    namePlaceholder: "简历名称（默认按岗位-公司）",
    /** The name a resume is saved under when the name box is empty; `date` is the current date and time. */
    defaultName: "简历 {date}",
    unsaved: "未保存",
    saved: "已保存",
  },
  /** The company and role the model read from the job description. */
  target: {
    detected: "识别到目标：{company} · {role}",
    unknownCompany: "（未知公司）",
    unknownRole: "（未知岗位）",
  },
  preview: {
    title: "预览",
    emptyTitle: "简历会显示在这里",
    emptyHint: "在左边贴上职位描述，点「生成简历」。",
    generating: "正在生成简历",
  },
  toast: {
    saved: "已保存「{name}」",
    savedHint: "可以在「历史简历」里找到它。",
    /** `reason` is an error text that is already a full sentence, or the Typst compiler's own message. */
    saveFailed: "没保存上：{reason}",
    saveFailedHint: "这份简历还在页面上，可以再试一次。",
    /** `reason` is the Typst compiler's own message. */
    pdfFailed: "PDF 没生成出来：{reason}",
    pdfFailedHint: "先看看预览里的编译错误，改好后再下载。",
  },
};
