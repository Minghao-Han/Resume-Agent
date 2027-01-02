import { describe, it, expect, vi } from "vitest";
import type { TypstEngine } from "../typstCheck";
import { sanitizeGeneratedTypst } from "../typstOutput";
import { buildResumeTools } from "./index";
import type { ResumeData } from "./resumeData";

function fakeData(): ResumeData {
  return {
    listExperiences: async () => [],
    getHighlights: async () => [],
    getProfile: async () => ({
      name: "", phone: "", email: "", location: "", github: "", linkedin: "", educations: [], skills: [],
    }),
    getTemplateSource: async () => null,
  };
}

const engine = (): TypstEngine => ({
  compileToSvg: async () => ({ svg: `<g class="typst-page" data-page-height="792"></g>`, pageCount: 1 }),
  measureAutoHeight: async () => 720,
  countBodyChars: (s) => s.length,
});

const deps = { data: fakeData(), engine: engine(), fetch: vi.fn(), lookup: async () => [] };

describe("buildResumeTools", () => {
  it("registers every resume tool exactly once", () => {
    expect(buildResumeTools(deps).list().map((t) => t.name).sort()).toEqual(
      ["compile_document", "compile_resume_draft", "fetch_url", "get_highlights", "get_profile", "get_template", "list_experiences",
        "list_supplementary_highlights"],
    );
  });

  it("reads the matching LinkedIn guest posting and allows a separate read of the original page", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response("Backend engineer"));
    const tools = buildResumeTools({ ...deps, fetch, lookup: async () => ["93.184.216.34"] });
    const tool = tools.get("fetch_url")!;
    const jdText = "https://www.linkedin.com/jobs/view/backend-engineer-4506565547/?source=search";
    const ctx = { runId: "r", taskIndex: 1, skillName: "analyze-jd", input: { jdText, jdIsUrl: true } };
    const guest = "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4506565547";
    expect(await tool.execute({ url: guest + "1" }, ctx)).toHaveProperty("error");
    expect(await tool.execute({ url: guest }, ctx)).toHaveProperty("status", 429);
    expect(await tool.execute({ url: "https://www.linkedin.com/jobs/view/4506565547" }, ctx)).toHaveProperty("text", "Backend engineer");
    expect(await tool.execute({ url: jdText }, ctx)).toHaveProperty("text", "Backend engineer");
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([guest, jdText]);
  });

  it("declares every tool as read access", () => {
    expect(buildResumeTools(deps).list().every((t) => t.access === "read")).toBe(true);
  });

  it("tags the tools that can reach the network", () => {
    const tagged = buildResumeTools(deps).list().filter((t) => t.tags?.includes("network")).map((t) => t.name).sort();
    expect(tagged).toEqual(["compile_document", "compile_resume_draft", "fetch_url"]);
  });

  it("tags the tools that read personal data", () => {
    const tagged = buildResumeTools(deps).list().filter((t) => t.tags?.includes("personal-data")).map((t) => t.name).sort();
    expect(tagged).toEqual(
      ["compile_resume_draft", "get_highlights", "get_profile", "get_template", "list_experiences", "list_supplementary_highlights"],
    );
  });

  it("does not echo the source back when the automatic fixes change nothing", async () => {
    const tool = buildResumeTools(deps).get("compile_document")!;
    const result = await tool.execute({ format: "typst", source: "= Resume" }, { runId: "r", taskIndex: 1, input: {} });
    expect(result).not.toHaveProperty("sanitizedSource");
  });

  it("returns the fixed source when the automatic fixes change it", async () => {
    const tool = buildResumeTools(deps).get("compile_document")!;
    const result = await tool.execute({ format: "typst", source: "costs $800" }, { runId: "r", taskIndex: 1, input: {} });
    expect(result).toHaveProperty("sanitizedSource", sanitizeGeneratedTypst("costs $800"));
  });

  it("rejects a format other than typst", () => {
    const tool = buildResumeTools(deps).get("compile_document")!;
    expect(tool.inputSchema.safeParse({ format: "docx", source: "x" }).success).toBe(false);
  });
});
