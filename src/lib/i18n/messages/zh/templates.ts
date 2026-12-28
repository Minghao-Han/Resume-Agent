/** Messages of the templates page. */
export const templates = {
  title: "模板",
  /** The name a new template starts with. */
  newName: "新模板",
  select: {
    label: "选择模板",
    placeholder: "新模板（未保存）",
    /** An option of the template list: the default template's name with a marker. */
    defaultOption: "{name}（默认）",
  },
  name: {
    label: "模板名称",
    placeholder: "模板名称",
  },
  actions: {
    create: "新建",
    makeDefault: "设为默认",
    delete: "删除模板",
    save: "保存",
    saveAsNew: "保存为新模板",
    saving: "保存中…",
  },
  badge: {
    compileFailed: "编译不过",
    pages: "{count} 页",
  },
  listFailed: {
    /** Followed by the error's own text. */
    title: "模板列表没读出来：",
    hint: "下面是一份空白起点，重试成功后才能看到已保存的模板。",
    retry: "重试",
  },
  emptyHint: "还没有保存过模板。下面是一份可以直接用的起点，改成你想要的样子后点「保存为新模板」，它就是你的第一个模板。",
  sourceLabel: "Typst 模板源码",
  previewHint: "右边的预览会跟着源码实时更新。",
  status: {
    dirty: "有未保存的修改",
    unsavedNew: "还没有保存为模板",
    saved: "所有修改已保存",
  },
  deleteConfirm: {
    title: "删除模板「{name}」？",
    description: "删除后无法恢复。用它生成过的简历不受影响，只是以后不能再选这个模板。",
    confirm: "删除模板",
    cancel: "保留",
  },
  toast: {
    openFailed: "这个模板没打开：{reason}",
    openFailedHint: "还停在原来的模板上，可以再选一次。",
    nameMissing: "还没有给模板起名字",
    nameMissingHint: "在名称框里填一个，再保存。",
    saved: "已保存模板「{name}」",
    savedHint: "下次生成简历时可以选它。",
    savedBrokenHint: "注意：它现在编译不过，用它生成简历会失败。",
    saveFailed: "没保存上：{reason}",
    saveFailedHint: "你的修改还在，可以再试一次。",
    madeDefault: "「{name}」已设为默认模板",
    madeDefaultHint: "生成简历时会先选中它。",
    makeDefaultFailed: "没设成默认：{reason}",
    makeDefaultFailedHint: "默认模板没有变，可以再试一次。",
    deleteFailed: "没删掉：{reason}",
    deleteFailedHint: "这个模板还在，可以再试一次。",
    deleted: "已删除模板「{name}」",
  },
};
