import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";

/** One line per highlight, enough to choose from: `summary` is the highlight's resumeBullet ("" when none). */
export type HighlightBrief = { id: string; title: string; summary: string; tags: string[]; skills: string[] };
export type ExperienceBrief = {
  id: string; title: string; org: string; type: string; startDate: string; endDate: string; highlights: HighlightBrief[];
};
export type ExperienceHeader = {
  id: string; title: string; org: string; type: string; startDate: string; endDate: string; location: string;
};
/** Every content column of the Highlight model (prisma/schema.prisma); ids, sortOrder and the relation are excluded. */
export const HIGHLIGHT_FIELDS = [
  "title", "situation", "task", "action", "result", "quantify", "resumeBullet", "tags", "skills",
] as const;
export type HighlightField = (typeof HIGHLIGHT_FIELDS)[number];
export type HighlightColumns = {
  title: string; situation: string; task: string; action: string; result: string; quantify: string;
  resumeBullet: string; tags: string[]; skills: string[];
};
/** The id, the parent experience's header, and only the columns that were asked for. */
export type HighlightDetail = { id: string; experience: ExperienceHeader } & Partial<HighlightColumns>;
export type Profile = {
  name: string; phone: string; email: string; location: string; github: string; linkedin: string;
  educations: Array<{
    school: string; degree: string; major: string; startDate: string; endDate: string;
    region: string; relevantCourses: string; gpa: string;
  }>;
  skills: Array<{ name: string; category: string }>;
};

export interface ResumeData {
  listExperiences(): Promise<ExperienceBrief[]>;
  /** Only the ids that exist, in the order requested; each carries only `fields`. */
  getHighlights(ids: string[], fields: HighlightField[]): Promise<HighlightDetail[]>;
  /** Empty strings and lists when nothing is saved. */
  getProfile(): Promise<Profile>;
  getTemplateSource(id: string): Promise<string | null>;
}

export type ResumeDb = Pick<PrismaClient, "experience" | "highlight" | "personalInfo" | "skill" | "resumeTemplate">;

const stringList = z.array(z.string());

/** Tags and skills are stored as JSON strings; anything unparsable counts as empty. */
function parseList(json: string): string[] {
  try {
    const parsed = stringList.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function headerOf(e: ExperienceHeader): ExperienceHeader {
  return {
    id: e.id, title: e.title, org: e.org, type: e.type,
    startDate: e.startDate, endDate: e.endDate, location: e.location,
  };
}

export function createPrismaResumeData(db: ResumeDb): ResumeData {
  return {
    async listExperiences() {
      const rows = await db.experience.findMany({
        orderBy: { createdAt: "desc" },
        include: { highlights: { orderBy: { sortOrder: "asc" } } },
      });
      return rows.map((e) => ({
        id: e.id, title: e.title, org: e.org, type: e.type, startDate: e.startDate, endDate: e.endDate,
        highlights: e.highlights.map((h) => ({
          id: h.id, title: h.title, summary: h.resumeBullet, tags: parseList(h.tags), skills: parseList(h.skills),
        })),
      }));
    },

    async getHighlights(ids, fields) {
      const unique = [...new Set(ids)];
      const rows = await db.highlight.findMany({
        where: { id: { in: unique } },
        include: { experience: true },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const details: HighlightDetail[] = [];
      for (const id of unique) {
        const row = byId.get(id);
        if (!row) continue;
        const columns: Partial<HighlightColumns> = {};
        for (const field of fields) {
          if (field === "tags" || field === "skills") columns[field] = parseList(row[field]);
          else columns[field] = row[field];
        }
        details.push({ id: row.id, experience: headerOf(row.experience), ...columns });
      }
      return details;
    },

    async getProfile() {
      const info = await db.personalInfo.findFirst({
        include: { educations: { orderBy: { sortOrder: "asc" } } },
      });
      const skills = await db.skill.findMany({ orderBy: [{ category: "asc" }, { name: "asc" }] });
      return {
        name: info?.name ?? "", phone: info?.phone ?? "", email: info?.email ?? "",
        location: info?.location ?? "", github: info?.github ?? "", linkedin: info?.linkedin ?? "",
        educations: (info?.educations ?? []).map((e) => ({
          school: e.school, degree: e.degree, major: e.major, startDate: e.startDate, endDate: e.endDate,
          region: e.region, relevantCourses: e.relevantCourses, gpa: e.gpa,
        })),
        skills: skills.map((s) => ({ name: s.name, category: s.category })),
      };
    },

    async getTemplateSource(id) {
      const template = await db.resumeTemplate.findUnique({ where: { id } });
      return template ? template.typstSource : null;
    },
  };
}
