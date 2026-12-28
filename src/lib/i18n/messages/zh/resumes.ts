/** Messages of the resumes page. */
export const resumes = {
  title: "历史简历",
  /** Shown in a list row when a resume has neither a company nor a role. */
  noTarget: "没有对应职位",
  search: {
    placeholder: "按名称、公司或岗位找",
    label: "搜索简历",
    noMatch: "没有名称、公司或岗位里带「{query}」的简历。",
    clear: "清除搜索",
  },
  loadFailed: {
    title: "历史简历没读出来",
    /** `{settings}` is replaced by a link to the settings page. */
    hint: "如果刚改过数据库设置，先到{settings}检查一下，再回来重试。",
    retry: "重试",
  },
  empty: {
    title: "还没有简历",
    hint: "贴一份职位描述，一两分钟就能生成第一份。",
    action: "去生成",
  },
  header: {
    generated: "生成于 {date}",
    generatedWithPages: "生成于 {date} · {count} 页",
    unsaved: "未保存",
  },
  actions: {
    discard: "放弃修改",
    save: "保存",
    saving: "保存中…",
    editSource: "编辑源码",
    downloadPdf: "下载 PDF",
    generatingPdf: "生成中…",
    delete: "删除简历",
  },
  sourceLabel: "Typst 源码",
  selectHint: "在左边选一份简历查看。",
  discardConfirm: {
    title: "放弃对源码的修改？",
    description: "这次没保存的改动会丢失，简历回到上次保存的样子。",
    confirm: "放弃修改",
    cancel: "继续编辑",
  },
  deleteConfirm: {
    title: "删除「{title}」？",
    description: "删除后无法恢复。已经下载到电脑里的 PDF 不受影响。",
    confirm: "删除简历",
    cancel: "保留",
  },
  toast: {
    saveFailed: "没保存上：{reason}",
    saveFailedHint: "你的修改还在，可以再试一次。",
    saved: "已保存对源码的修改",
    savedHint: "下载的 PDF 也已更新。",
    pdfNotUpdated: "源码已保存，但 PDF 没更新上",
    /** `{reason}` is the Typst compiler's own message. */
    pdfCompileFailedHint: "{reason}。改好后再保存一次，下载到的才是新版本。",
    /** `{reason}` is an error message that is already a full sentence. */
    pdfUploadFailedHint: "{reason}再保存一次，下载到的才是新版本。",
    downloadStarted: "PDF 已开始下载",
    pdfFailed: "PDF 没生成出来：{reason}",
    pdfFailedHint: "这份简历的源码编译不过，可以点「编辑源码」看看哪里出错。",
    deleteFailed: "没删掉：{reason}",
    deleteFailedHint: "这份简历还在，可以再试一次。",
    deleted: "已删除「{title}」",
  },
};
