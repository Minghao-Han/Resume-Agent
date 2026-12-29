/** The /settings page: the model card and the "数据存在哪" (database) card. */
export const settings = {
  title: "设置",
  subtitle: "只保存在你的电脑上",
  sections: { llm: "模型", database: "数据存在哪", language: "语言" },
  language: { description: "选择后立即生效，保存在这个浏览器里。", hint: "模型写的任务标题和说明也会用这个语言；简历正文的语言不受影响。" },
  /** The one-line status under a section's name, and the line in a card's footer. */
  status: {
    loading: "读取中…",
    failed: "读取失败",
    unsaved: "有未保存的修改",
    allSaved: "所有修改已保存",
    configured: "已配置",
    missing: "缺 {missing}",
    local: "本机文件",
    turso: "Turso 云数据库",
    tursoInvalid: "Turso 地址不可用",
    tursoNoToken: "Turso · 缺访问令牌",
  },
  actions: { save: "保存", saving: "保存中…", testConnection: "测试连接", testing: "测试中…" },
  /** The mark next to a field whose value differs from the saved one. */
  changed: "已改动",
  /** Shared by the API key and the Turso token: both are shown only as their last four characters. */
  secret: {
    hint: "保存后只显示末四位，不会再完整展示。",
    set: "已设置，留空表示不修改",
    setLast4: "已设置（末四位 ••••{last4}），留空表示不修改",
  },
  /** The reason shown when a request failed without an error code from the server. */
  unreadableResponse: "服务器无响应或返回的内容无法识别。",
  /** `reason` is a whole sentence: the text of an error code, or `unreadableResponse`. */
  loadFailed: "读取设置失败：{reason}请刷新页面重试。",
  saveFailed: "没保存上：{reason}你的修改还在，可以再试一次。",
  llm: {
    description: "应用用三档模型分工：简单的步骤用便宜的，写正文用最好的。",
    loadFailedTitle: "没读到模型设置",
    missingNotice: "还缺 {missing}。补全并保存后才能生成简历。",
    apiFormat: {
      label: "API 格式",
      hint: "GPT-6 工具调用请选择 Responses，也可使用支持 Chat Completions 的服务。",
    },
    baseUrl: {
      label: "接口地址",
      hint: "兼容 OpenAI 格式的接口，如 https://example.com/v1。留空则使用 OpenAI 官方地址。",
      placeholder: "留空则使用 OpenAI 官方地址",
      invalid: "地址要以 http:// 或 https:// 开头，如 https://example.com/v1。",
    },
    apiKey: {
      label: "API 密钥",
      placeholder: "请输入 API 密钥",
      reentry: "更换接口地址需要重新输入密钥",
      spaces: "密钥中间不能有空格，检查一下是不是多粘贴了内容。",
    },
    /** In any field: a character the settings file cannot hold. */
    unsafeText: "不能包含单引号或换行，请删掉后再保存。",
    tiers: {
      fast: { label: "快速模型", hint: "读 JD、打标签这类简单步骤" },
      standard: { label: "标准模型", hint: "挑选经历、对话修改" },
      strong: { label: "强模型", hint: "撰写简历正文" },
    },
    test: {
      ok: "连接正常",
      saveFirst: "先保存，再测试",
      completeFirst: "补全并保存后可以测试",
      failed: "测试没跑成：{reason}可以再试一次。",
    },
    toast: {
      invalidTitle: "没有保存：有内容需要先改",
      invalidDescription: "标红的输入框下面写了原因。",
      savedTitle: "模型设置已保存",
      savedDescription: "下次生成简历时生效。",
      savedMissing: "还缺 {missing}，生成简历前记得补上。",
    },
  },
  database: {
    description: "默认存在本机的一个文件里；也可以改用 Turso 云数据库，方便多台电脑共用。",
    loadFailedTitle: "没读到数据库设置",
    source: { local: "本机文件", turso: "Turso", notSet: "还没有设置", active: "当前使用", unusable: "地址不可用" },
    notice: {
      invalidTitle: "已保存的 Turso 地址不可用",
      /** `reason` is a whole sentence: which problem the saved URL has. */
      invalidDescription: "{reason}应用暂时读写不了数据，你的经历和简历暂时看不到。本机文件里的数据没有丢。",
      tokenTitle: "Turso 地址已保存，但还缺访问令牌",
      tokenDescription: "没有令牌时读写会失败，你的经历和简历暂时看不到。本机文件里的数据没有丢。",
      fillToken: "填写令牌",
      switchToLocal: "先切回本机文件",
    },
    url: {
      label: "Turso 地址",
      hint: "留空则使用本机文件。形如 libsql://<数据库名>.turso.io",
      placeholder: "留空则使用本机文件",
    },
    token: {
      label: "访问令牌",
      placeholder: "请输入 Turso 令牌",
      reentry: "更换数据库地址需要重新输入令牌",
    },
    maintenance: {
      title: "Turso 数据库维护",
      applySchema: "应用数据库结构",
      applying: "应用中…",
      copy: "把本地数据复制到 Turso",
      copying: "复制中…",
      copyNote: "复制只在 Turso 的所有表都为空时进行，不会覆盖已有数据，也不会改动本机文件。",
      saveFirst: "请先保存",
      fixUrlFirst: "请先改正 Turso 地址",
      needsTurso: "保存 Turso 地址后可用",
      noResponse: "操作没有完成：服务器没有响应。可以再试一次。",
    },
    /** The lines under the maintenance buttons after an action. */
    result: {
      connected: "连接成功",
      noTables: "还没有任何数据表",
      tables: "数据表 {count} 个：{tables}",
      tableRows: "{name}（{count} 行）",
      failedMigrations: "有未完成的迁移记录：{names}，需要先手动处理",
      pendingMigrations: "有 {count} 个迁移未应用，请点「应用数据库结构」",
      schemaCurrent: "数据库结构已是最新",
      nothingToApply: "数据库结构已是最新，没有需要应用的迁移",
      applied: "已应用 {count} 个迁移：{names}",
      checksumMismatch: "这些已应用的迁移文件和记录不一致（未重新执行）：{names}",
      copied: "已复制 {count} 行数据",
      copiedTable: "{name}：{count} 行",
    },
    toast: {
      invalidTitle: "没有保存：Turso 地址需要先改",
      invalidDescription: "输入框下面写了原因。",
      savedTitle: "数据库设置已保存",
      nowLocal: "现在使用本机文件。",
      nowTurso: "现在使用 Turso。可以点「测试连接」确认能连上。",
      switchedTitle: "已切回本机文件",
      switchedDescription: "本机文件里的数据原样还在。",
    },
    switchConfirm: {
      title: "切回本机文件？",
      description: "会清掉已保存的 Turso 地址和令牌，应用改为读写本机文件。Turso 上的数据不会被删除，之后可以再填回来。",
      confirm: "切回本机文件",
      cancel: "保持现状",
    },
  },
};
