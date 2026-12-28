import type { Messages } from "../zh";

export const assistant: Messages["assistant"] = {
  title: "Assistant",
  description: "View and change the app's skills: the rules for generating resumes and distilling experiences.",
  placeholder: "Which rule do you want to see or change?",
  emptyHint: "Ask what a rule says, or ask to change it. Type @ to name a skill. Each change lists the files it touched.",
  starters: {
    listSkills: "What skills are there?",
    bulletLimit: "How many bullets can an experience have on a resume?",
  },
  clear: "Clear conversation (skill changes are kept)",
  toast: {
    cleared: "Conversation cleared",
    clearedHint: "Skill changes are kept.",
    undo: "Undo",
  },
  activity: {
    listSkills: "List skills",
    listSkillsLive: "Listing skills…",
    readSkill: "Read skill",
    readSkillLive: "Reading a skill…",
    readSkillLiveArg: "Reading skill {arg}…",
    writeSkill: "Write skill",
    writeSkillLive: "Writing a skill…",
    writeSkillLiveArg: "Writing skill {arg}…",
    deleteSkill: "Delete skill",
    deleteSkillLive: "Deleting a skill…",
    deleteSkillLiveArg: "Deleting skill {arg}…",
  },
};
