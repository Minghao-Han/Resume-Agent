import { z } from "zod";
import { defineTool, type Tool } from "@/lib/framework";
import { sanitizeTemplateSource } from "../templateSanitize";
import { resumeIdsByInput } from "./resumeIds";
import { TAG_PERSONAL_DATA } from "./policy";
import { HIGHLIGHT_FIELDS, type ExperienceBrief, type HighlightBrief, type ResumeData } from "./resumeData";

export const MAX_HIGHLIGHT_IDS = 20;
/** Bound on the ids already on a resume; far above what one page holds. */
export const MAX_EXCLUDED_HIGHLIGHT_IDS = 100;

const getHighlightsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(MAX_HIGHLIGHT_IDS),
  fields: z
    .array(z.enum(HIGHLIGHT_FIELDS))
    .min(1)
    .refine((fields) => new Set(fields).size === fields.length, { message: "fields must not contain duplicates" }),
});

const supplementarySchema = z.object({
  excludeHighlightIds: z.array(z.string().min(1)).max(MAX_EXCLUDED_HIGHLIGHT_IDS),
});

/** Copies only the brief columns, so nothing else the data source may carry reaches the model. */
function briefOf(e: ExperienceBrief, highlights: HighlightBrief[]): ExperienceBrief {
  return {
    id: e.id, title: e.title, org: e.org, type: e.type, startDate: e.startDate, endDate: e.endDate,
    highlights: highlights.map((h) => ({ id: h.id, title: h.title, summary: h.summary, tags: h.tags, skills: h.skills })),
  };
}

/** Every highlight not in `excluded`, under its experience; experiences left with none are dropped. */
function supplementaryHighlights(experiences: ExperienceBrief[], excluded: string[]): ExperienceBrief[] {
  const skip = new Set(excluded);
  return experiences.flatMap((e) => {
    const remaining = e.highlights.filter((h) => !skip.has(h.id));
    if (remaining.length === 0) return [];
    return [{ ...briefOf(e, remaining), ...(e.location ? { location: e.location } : {}) }];
  });
}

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
      execute: async () => ({ experiences: (await data.listExperiences()).map((e) => briefOf(e, e.highlights)) }),
    }),
    defineTool({
      ...common,
      name: "list_supplementary_highlights",
      description:
        "Briefly list the saved highlights NOT already on the resume: pass the ids already used in " +
        "excludeHighlightIds. Returns experience headers, including saved locations, and each highlight's id, " +
        "title, tags, skills and saved resumeBullet in summary. Use the returned summary directly; do not fetch it again.",
      inputSchema: supplementarySchema,
      execute: async ({ excludeHighlightIds }, ctx) => {
        const aliases = ctx.input && typeof ctx.input === "object" ? resumeIdsByInput.get(ctx.input) : undefined;
        const excluded = aliases ? excludeHighlightIds.map(aliases.storedHighlightId) : excludeHighlightIds;
        const experiences = supplementaryHighlights(await data.listExperiences(), excluded);
        return { experiences: aliases ? aliases.project(experiences) : experiences };
      },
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
        "Read this run's resume template. Recognized personal fields are cleared or prefilled according to the skill's settings.",
      inputSchema: z.object({ prefillPersonalFields: z.boolean().optional() }),
      execute: async ({ prefillPersonalFields }, ctx) => {
        const input = templateInputSchema.safeParse(ctx.input);
        if (!input.success) return { error: "The run input is missing templateId." };
        const source = await data.getTemplateSource(input.data.templateId);
        if (source === null) return { error: "The template does not exist." };
        const profile = prefillPersonalFields === false ? undefined : await data.getProfile();
        return { source: sanitizeTemplateSource(source, profile) };
      },
    }),
  ];
}
