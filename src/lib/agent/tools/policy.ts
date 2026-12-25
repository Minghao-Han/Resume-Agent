import type { GeneratedSkillPolicy } from "@/lib/framework";

export const TAG_NETWORK = "network";
export const TAG_PERSONAL_DATA = "personal-data";

/** A generated skill must not combine a tool that reaches the network with one that reads personal data. */
export const RESUME_SKILL_POLICY: GeneratedSkillPolicy = {
  isolate: [{ sink: TAG_NETWORK, source: TAG_PERSONAL_DATA }],
};
