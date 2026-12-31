import { z } from "zod";
import type { SkillSet } from "./skill";
import { defineTool } from "./tool";

export function createKnowledgeTool(references: string[], knowledge?: SkillSet["knowledge"]) {
  const guides = [...new Set(references)].flatMap((name) => {
    const guide = knowledge?.get(name);
    return guide ? [guide] : [];
  });
  if (guides.length === 0) return;

  const byName = new Map(guides.map((guide) => [guide.name, guide]));
  return defineTool({
    name: "read_knowledge",
    description: "Read only the optional guides you need for this task. Reuse any guide already read.\n" +
      guides.map(({ name, description }) => `${name}: ${description}`).join("\n"),
    access: "read",
    inputSchema: z.object({ names: z.array(z.enum([...byName.keys()])).min(1) }),
    async execute({ names }) {
      const sections = await Promise.all([...new Set(names)].map(async (name) =>
        `## ${name}\n${await byName.get(name)!.readPrompt()}`));
      return sections.join("\n\n");
    },
  });
}
