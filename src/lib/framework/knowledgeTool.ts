import { z } from "zod";
import type { KnowledgeSkill, SkillSet } from "./skill";
import { defineTool } from "./tool";

function referencedGuides(references: string[], knowledge?: SkillSet["knowledge"]) {
  return [...new Set(references)].flatMap((name) => {
    const guide = knowledge?.get(name);
    return guide ? [guide] : [];
  });
}

async function formatGuide(guide: KnowledgeSkill) {
  return `## ${guide.name}\n${await guide.readPrompt()}`;
}

export async function readReferencedGuides(references: string[], knowledge?: SkillSet["knowledge"]) {
  return (await Promise.all(referencedGuides(references, knowledge).map(formatGuide))).join("\n\n");
}

export function createKnowledgeTool(references: string[], knowledge?: SkillSet["knowledge"]) {
  const guides = referencedGuides(references, knowledge);
  if (guides.length === 0) return;

  const byName = new Map(guides.map((guide) => [guide.name, guide]));
  return defineTool({
    name: "read_knowledge",
    description: "Read only the optional guides you need for this task. Reuse any guide already read.\n" +
      guides.map(({ name, description }) => `${name}: ${description}`).join("\n"),
    access: "read",
    inputSchema: z.object({ names: z.array(z.enum([...byName.keys()])).min(1) }),
    async execute({ names }) {
      return readReferencedGuides(names, byName);
    },
  });
}
