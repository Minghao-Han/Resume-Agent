import { z } from "zod";
import { defineTool, type Tool } from "@/lib/framework";
import { sanitizeTemplateSource } from "../templateSanitize";
import { TAG_PERSONAL_DATA } from "./policy";
import { HIGHLIGHT_FIELDS, type ResumeData } from "./resumeData";

export const MAX_HIGHLIGHT_IDS = 20;

const getHighlightsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(MAX_HIGHLIGHT_IDS),
  fields: z
    .array(z.enum(HIGHLIGHT_FIELDS))
    .min(1)
    .refine((fields) => new Set(fields).size === fields.length, { message: "fields must not contain duplicates" }),
});

const templateInputSchema = z.looseObject({ templateId: z.string().min(1) });

export function createDataTools(data: ResumeData): Tool[] {
  const common = { access: "read" as const, tags: [TAG_PERSONAL_DATA] };

  return [
    defineTool({
      ...common,
      name: "list_experiences",
      description:
        "Briefly list ALL highlights: every experience's header (id, title, org, type, dates), and under it each " +
        "highlight's id, title, a one-line summary, tags and skills. No STAR details. " +
        "After choosing, fetch details by highlight id with get_highlights.",
      inputSchema: z.object({}),
      execute: async () => ({ experiences: await data.listExperiences() }),
    }),
    defineTool({
      ...common,
      name: "get_highlights",
      description:
        `Fetch specific highlights by highlight id (1 to ${MAX_HIGHLIGHT_IDS}). Each result has its id, its ` +
        "experience's header and only the requested columns: the ones named in fields, or, when the fields " +
        "parameter is not offered, a preset set of columns. " +
        `Columns: ${HIGHLIGHT_FIELDS.join(", ")}. Ids that do not exist are listed in missing.`,
      inputSchema: getHighlightsSchema,
      execute: async ({ ids, fields }) => {
        const highlights = await data.getHighlights(ids, fields);
        if (highlights.length === 0) return { error: "No highlights were found for these ids." };
        const found = new Set(highlights.map((h) => h.id));
        return { highlights, missing: ids.filter((id) => !found.has(id)) };
      },
    }),
    defineTool({
      ...common,
      name: "get_profile",
      description: "Read the saved personal info: name, contact details, education and the skills list.",
      inputSchema: z.object({}),
      execute: async () => ({ profile: await data.getProfile() }),
    }),
    defineTool({
      ...common,
      name: "get_template",
      description:
        "Read this run's resume template (Typst source), with personal fields rewritten from the saved profile.",
      inputSchema: z.object({}),
      execute: async (_args, ctx) => {
        const input = templateInputSchema.safeParse(ctx.input);
        if (!input.success) return { error: "The run input is missing templateId." };
        const source = await data.getTemplateSource(input.data.templateId);
        if (source === null) return { error: "The template does not exist." };
        return { source: sanitizeTemplateSource(source, await data.getProfile()) };
      },
    }),
  ];
}
