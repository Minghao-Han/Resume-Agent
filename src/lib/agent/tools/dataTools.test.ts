import { describe, it, expect, vi } from "vitest";
import type { Tool } from "@/lib/framework";
import { createResumeIds, resumeIdsByInput } from "./resumeIds";
import { createDataTools, MAX_EXCLUDED_HIGHLIGHT_IDS } from "./dataTools";
import {
  HIGHLIGHT_FIELDS, type ExperienceBrief, type HighlightBrief, type HighlightDetail, type Profile, type ResumeData,
} from "./resumeData";

const ctx = { runId: "r", taskIndex: 1, input: { templateId: "t1" } };
const header = { id: "e1", title: "T", org: "O", type: "intern", startDate: "", endDate: "", location: "" };
const emptyProfile: Profile = {
  name: "", phone: "", email: "", location: "", github: "", linkedin: "", educations: [], skills: [],
};

function byName(tools: Tool[], name: string): Tool {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

function detail(id: string): HighlightDetail {
  return { id, experience: header, resumeBullet: `bullet ${id}` };
}

function brief(id: string): HighlightBrief {
  return { id, title: `title ${id}`, summary: `bullet ${id}`, tags: ["backend"], skills: ["Go"] };
}

function experience(id: string, highlightIds: string[]): ExperienceBrief {
  return {
    id, title: "Backend Intern", org: "Acme", type: "intern", startDate: "2025-01", endDate: "2025-06",
    highlights: highlightIds.map(brief),
  };
}

function fakeData({ highlights = [], template = null, profile = {}, experiences = [] }: {
  highlights?: HighlightDetail[]; template?: string | null; profile?: Partial<Profile>; experiences?: ExperienceBrief[];
} = {}) {
  return {
    listExperiences: vi.fn(async () => experiences),
    getHighlights: vi.fn(async (ids: string[]) => highlights.filter((h) => ids.includes(h.id))),
    getProfile: vi.fn(async () => ({ ...emptyProfile, ...profile })),
    getTemplateSource: vi.fn(async () => template),
  } satisfies ResumeData;
}

const schema = byName(createDataTools(fakeData()), "get_highlights").inputSchema;
const supplementarySchema = byName(createDataTools(fakeData()), "list_supplementary_highlights").inputSchema;

describe("data tools", () => {
  it("resolves supplementary exclusions and appends short IDs to the current snapshot", async () => {
    const saved = experience("stored-experience", ["stored-selected", "stored-extra"]);
    const aliases = createResumeIds();
    aliases.project([{ ...saved, highlights: saved.highlights.slice(0, 1) }]);
    const input = {};
    resumeIdsByInput.set(input, aliases);
    const tool = byName(createDataTools(fakeData({ experiences: [saved] })), "list_supplementary_highlights");
    const task = { ...ctx, input };
    await expect(tool.execute({ excludeHighlightIds: ["h1"] }, task)).resolves.toMatchObject({
      experiences: [{ id: "e1", highlights: [{ id: "h2" }] }],
    });
    expect(aliases.storedHighlightId("h2")).toBe("stored-extra");
    await expect(tool.execute({ excludeHighlightIds: ["e1"] }, task)).rejects.toThrow("Unknown highlight ID");
    expect(() => createResumeIds().storedHighlightId("h2")).toThrow("Unknown highlight ID");
  });

  it("declares every data tool as read-only personal data", () => {
    const tools = createDataTools(fakeData());
    expect(tools).toHaveLength(5);
    for (const tool of tools) expect(tool).toMatchObject({ access: "read", tags: ["personal-data"] });
  });

  it("asks the data source for exactly the requested ids and fields", async () => {
    const data = fakeData({ highlights: [detail("h1")] });
    await byName(createDataTools(data), "get_highlights").execute({ ids: ["h1"], fields: ["resumeBullet", "tags"] }, ctx);
    expect(data.getHighlights).toHaveBeenCalledWith(["h1"], ["resumeBullet", "tags"]);
  });

  it("reports unknown highlight ids in missing and still returns the rest", async () => {
    const tool = byName(createDataTools(fakeData({ highlights: [detail("h1")] })), "get_highlights");
    expect(await tool.execute({ ids: ["h1", "nope"], fields: ["resumeBullet"] }, ctx)).toEqual({
      highlights: [detail("h1")], missing: ["nope"],
    });
  });

  it("returns an error result when none of the ids exist", async () => {
    const tool = byName(createDataTools(fakeData()), "get_highlights");
    expect(await tool.execute({ ids: ["nope"], fields: ["title"] }, ctx)).toEqual({ error: "No highlights were found for these ids." });
  });

  it("accepts between 1 and 20 highlight ids", () => {
    const ids = (n: number) => ({ ids: Array.from({ length: n }, (_, i) => `h${i}`), fields: ["title"] });
    expect([0, 1, 20, 21].map((n) => schema.safeParse(ids(n)).success)).toEqual([false, true, true, false]);
  });

  it("requires the fields argument, with no default", () => {
    expect(schema.safeParse({ ids: ["h1"] }).success).toBe(false);
    expect(schema.safeParse({ ids: ["h1"], fields: [] }).success).toBe(false);
  });

  it("rejects an unknown field name", () => {
    expect(schema.safeParse({ ids: ["h1"], fields: ["rawInput"] }).success).toBe(false);
  });

  it("rejects a repeated field name with an English message for the model", () => {
    const parsed = schema.safeParse({ ids: ["h1"], fields: ["title", "title"] });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe("fields must not contain duplicates");
  });

  it("lists every selectable column in the tool description", () => {
    const { description } = byName(createDataTools(fakeData()), "get_highlights");
    for (const field of HIGHLIGHT_FIELDS) expect(description).toContain(field);
  });

  it("describes the columns correctly whether or not fields is offered to the model", () => {
    const { description } = byName(createDataTools(fakeData()), "get_highlights");
    expect(description).toContain("requested columns");
    expect(description).toMatch(/not offered.*preset/);
  });

  it("returns the run's template with personal fields rewritten from the profile", async () => {
    const data = fakeData({ template: '#let name = "Old Name"\n= Resume', profile: { name: "New Name" } });
    const tool = byName(createDataTools(data), "get_template");
    expect(await tool.execute({}, ctx)).toEqual({ source: '#let name = "New Name"\n= Resume' });
  });

  it("returns a template without saved profile values when requested by the skill", async () => {
    const data = fakeData({
      template: '#let name = "Sample"\n#let email = "sample@example.test"\n= Resume',
      profile: { name: "Saved Name", email: "saved@example.test" },
    });
    const tools = createDataTools(data);
    expect(await byName(tools, "get_template").execute({ prefillPersonalFields: false }, ctx))
      .toEqual({ source: '#let name = ""\n#let email = ""\n= Resume' });
    expect(data.getProfile).not.toHaveBeenCalled();
    expect(await byName(tools, "get_profile").execute({}, ctx)).toMatchObject({
      profile: { name: "Saved Name", email: "saved@example.test" },
    });
  });

  it("reports a run input without a template id as an error result", async () => {
    const tool = byName(createDataTools(fakeData()), "get_template");
    expect(await tool.execute({}, { ...ctx, input: {} })).toEqual({ error: "The run input is missing templateId." });
  });

  it("reports a missing template as an error result", async () => {
    const tool = byName(createDataTools(fakeData()), "get_template");
    expect(await tool.execute({}, ctx)).toEqual({ error: "The template does not exist." });
  });
});

describe("list_supplementary_highlights", () => {
  const run = (experiences: ExperienceBrief[], excludeHighlightIds: string[]) =>
    byName(createDataTools(fakeData({ experiences })), "list_supplementary_highlights")
      .execute({ excludeHighlightIds }, ctx);

  it("lists every highlight that is not excluded, with its experience header", async () => {
    expect(await run([experience("e1", ["h1", "h2"])], ["h1"])).toEqual({ experiences: [experience("e1", ["h2"])] });
  });

  it("includes the saved bullet and location in a single result", async () => {
    const entry = { ...experience("e1", ["h1"]), location: "Pittsburgh, PA" };
    expect(await run([entry], [])).toEqual({ experiences: [entry] });
  });

  it("leaves out an experience whose highlights are all excluded", async () => {
    const result = await run([experience("e1", ["h1"]), experience("e2", ["h2"])], ["h1"]);
    expect(result).toEqual({ experiences: [experience("e2", ["h2"])] });
  });

  it("returns only the brief columns, never STAR details or raw input", async () => {
    const stored = { ...experience("e1", ["h1"]), rawInput: "secret notes", chatHistory: "[]", sessionId: "s1" };
    stored.highlights = [{ ...brief("h1"), situation: "STAR text" } as HighlightBrief];
    const text = JSON.stringify(await run([stored], []));
    expect(text).not.toMatch(/rawInput|chatHistory|sessionId|situation|secret notes|STAR text/);
  });

  it("returns an empty list when every highlight is excluded", async () => {
    expect(await run([experience("e1", ["h1"])], ["h1"])).toEqual({ experiences: [] });
  });

  it("accepts an empty exclusion list", () => {
    expect(supplementarySchema.safeParse({ excludeHighlightIds: [] }).success).toBe(true);
  });

  it("rejects a call without the exclusion list", () => {
    expect(supplementarySchema.safeParse({}).success).toBe(false);
  });

  it("rejects an empty id", () => {
    expect(supplementarySchema.safeParse({ excludeHighlightIds: [""] }).success).toBe(false);
  });

  it("rejects more excluded ids than the bound", () => {
    const tooMany = Array.from({ length: MAX_EXCLUDED_HIGHLIGHT_IDS + 1 }, (_, i) => `h${i}`);
    expect(supplementarySchema.safeParse({ excludeHighlightIds: tooMany }).success).toBe(false);
  });
});
