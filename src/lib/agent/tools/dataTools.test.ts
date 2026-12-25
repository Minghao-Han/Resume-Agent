import { describe, it, expect, vi } from "vitest";
import type { Tool } from "@/lib/framework";
import { createDataTools } from "./dataTools";
import { HIGHLIGHT_FIELDS, type HighlightDetail, type Profile, type ResumeData } from "./resumeData";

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

function fakeData({ highlights = [], template = null, profile = {} }: {
  highlights?: HighlightDetail[]; template?: string | null; profile?: Partial<Profile>;
} = {}) {
  return {
    listExperiences: vi.fn(async () => []),
    getHighlights: vi.fn(async (ids: string[]) => highlights.filter((h) => ids.includes(h.id))),
    getProfile: vi.fn(async () => ({ ...emptyProfile, ...profile })),
    getTemplateSource: vi.fn(async () => template),
  } satisfies ResumeData;
}

const schema = byName(createDataTools(fakeData()), "get_highlights").inputSchema;

describe("data tools", () => {
  it("declares every data tool as read-only personal data", () => {
    const tools = createDataTools(fakeData());
    expect(tools).toHaveLength(4);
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

  it("reports a run input without a template id as an error result", async () => {
    const tool = byName(createDataTools(fakeData()), "get_template");
    expect(await tool.execute({}, { ...ctx, input: {} })).toEqual({ error: "The run input is missing templateId." });
  });

  it("reports a missing template as an error result", async () => {
    const tool = byName(createDataTools(fakeData()), "get_template");
    expect(await tool.execute({}, ctx)).toEqual({ error: "The template does not exist." });
  });
});
