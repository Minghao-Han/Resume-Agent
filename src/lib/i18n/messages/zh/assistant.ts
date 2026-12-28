/** The assistant drawer. */
export const assistant = {
  /** The button that opens the drawer, and the drawer's title. */
  title: "助手",
  description: "查看和修改应用的 skill：生成简历、提炼经历时遵循的规则。",
  placeholder: "想了解或修改哪条规则？",
  emptyHint: "可以问它规则是什么，也可以让它改；输入 @ 可以点名某个 skill。改动会列出涉及的文件。",
  /** One-click questions in an empty conversation; a click sends the text as the user's message. */
  starters: {
    listSkills: "现在有哪些 skill？",
    bulletLimit: "简历里每段经历最多写几条？",
  },
  clear: "清空对话（不影响已经改过的 skill）",
  toast: {
    cleared: "已清空对话",
    clearedHint: "已经改过的 skill 不受影响。",
    undo: "撤销",
  },
  /** How the inline run activity names the assistant's skill tools (src/lib/assistantChat.ts). */
  activity: {
    listSkills: "查看 skill 列表",
    listSkillsLive: "正在查看 skill 列表…",
    readSkill: "读取 skill",
    readSkillLive: "正在读取 skill…",
    readSkillLiveArg: "正在读取 skill：{arg}…",
    writeSkill: "写入 skill",
    writeSkillLive: "正在写入 skill…",
    writeSkillLiveArg: "正在写入 skill：{arg}…",
    deleteSkill: "删除 skill",
    deleteSkillLive: "正在删除 skill…",
    deleteSkillLiveArg: "正在删除 skill：{arg}…",
  },
};
