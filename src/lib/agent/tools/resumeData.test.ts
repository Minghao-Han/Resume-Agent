import { describe, it, expect, vi } from "vitest";
import { createPrismaResumeData, HIGHLIGHT_FIELDS, type HighlightField, type ResumeDb } from "./resumeData";

type Row = {
  id: string; title: string; org: string; type: string; startDate: string; endDate: string; location: string;
  rawInput: string; chatHistory: string; sessionId: string;
  highlights: Array<Record<string, unknown> & { id: string }>;
};

const row: Row = {
  id: "e1", title: "Backend Intern", org: "Acme", type: "intern", startDate: "2026-05", endDate: "2026-08",
  location: "Pittsburgh, PA", rawInput: "secret notes", chatHistory: "[]", sessionId: "s1",
  highlights: [{ id: "h1", title: "Cache", situation: "s", task: "t", action: "a", result: "r", quantify: "40%",
    resumeBullet: "Cut latency 40%", tags: '["backend"]', skills: "not json", sortOrder: 0 }],
};

function fakeDb({ experiences = [] }: { experiences?: Row[] }): ResumeDb {
  return {
    experience: { findMany: vi.fn(async () => experiences) },
    highlight: {
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) =>
        experiences.flatMap(({ highlights, ...experience }) =>
          highlights.filter((h) => args.where.id.in.includes(h.id)).map((h) => ({ ...h, experience })),
        ),
      ),
    },
    personalInfo: { findFirst: vi.fn(async () => null) },
    skill: { findMany: vi.fn(async () => []) },
    resumeTemplate: { findUnique: vi.fn(async () => null) },
  } as unknown as ResumeDb;
}

describe("createPrismaResumeData", () => {
  it("lists every highlight with a one-line summary and no STAR details", async () => {
    const data = createPrismaResumeData(fakeDb({ experiences: [row] }));
    expect(await data.listExperiences()).toEqual([{
      id: "e1", title: "Backend Intern", org: "Acme", type: "intern", startDate: "2026-05", endDate: "2026-08", location: "Pittsburgh, PA",
      highlights: [{ id: "h1", title: "Cache", summary: "Cut latency 40%", tags: ["backend"], skills: [] }],
    }]);
  });

  it("returns only the requested highlights, each with its experience header", async () => {
    const two = { ...row, highlights: [...row.highlights, { ...row.highlights[0], id: "h2", title: "Queue" }] };
    const details = await createPrismaResumeData(fakeDb({ experiences: [two] })).getHighlights(["h2"], ["title"]);
    expect(details).toEqual([{
      id: "h2", title: "Queue",
      experience: { id: "e1", title: "Backend Intern", org: "Acme", type: "intern",
        startDate: "2026-05", endDate: "2026-08", location: "Pittsburgh, PA" },
    }]);
  });

  it("returns only the requested columns of a highlight", async () => {
    const [detail] = await createPrismaResumeData(fakeDb({ experiences: [row] })).getHighlights(["h1"], ["resumeBullet"]);
    expect(detail.resumeBullet).toBe("Cut latency 40%");
    expect(Object.keys(detail).sort()).toEqual(["experience", "id", "resumeBullet"]);
  });

  it("returns the STAR-Q columns when they are requested", async () => {
    const fields: HighlightField[] = ["situation", "task", "action", "result", "quantify", "tags"];
    const [detail] = await createPrismaResumeData(fakeDb({ experiences: [row] })).getHighlights(["h1"], fields);
    expect(detail).toMatchObject({ situation: "s", task: "t", action: "a", result: "r", quantify: "40%", tags: ["backend"] });
  });

  it("never returns raw notes or chat data with a highlight", async () => {
    const details = await createPrismaResumeData(fakeDb({ experiences: [row] })).getHighlights(["h1"], [...HIGHLIGHT_FIELDS]);
    expect(JSON.stringify(details)).not.toMatch(/secret notes|rawInput|sessionId|chatHistory/);
  });

  it("returns an empty profile when nothing is saved", async () => {
    const profile = await createPrismaResumeData(fakeDb({})).getProfile();
    expect(profile).toMatchObject({ name: "", educations: [], skills: [] });
  });
});
