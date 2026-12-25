// Guard: with English skills and inputs, nothing the app's tools and the framework write to the model may be Chinese.
import { describe, it, expect } from "vitest";
import {
  AgentRuntime, EventBus, PlanCache, SkillStore,
  type CacheFs, type LlmClient, type LlmRequest, type LlmResponse, type LlmToolCall, type SkillFs,
} from "@/lib/framework";
import { onlySkill } from "./runtime";
import { buildResumeTools } from "./tools";
import { RESUME_SKILL_POLICY } from "./tools/policy";
import type { ResumeData } from "./tools/resumeData";
import { buildAssistantTools, type SkillDirFs } from "./tools/skillAdminTools";

const CJK = /[一-鿿]/;

function scriptedLlm(responses: LlmResponse[]): LlmClient & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  let next = 0;
  return {
    requests,
    async complete(request) {
      requests.push({ ...request, messages: [...request.messages] });
      const response = responses[next++];
      if (!response) throw new Error("scripted LLM ran out of responses");
      return response;
    },
  };
}

let callId = 0;
function tc(name: string, args: unknown): LlmToolCall {
  callId += 1;
  return { id: `c${callId}`, name, args };
}
function res(toolCalls: LlmToolCall[]): LlmResponse {
  return { text: "Checking.", toolCalls, inputTokens: 1, outputTokens: 1 };
}

function memorySkillFs(files: Record<string, string>): SkillFs {
  return {
    async readdir(dir) {
      const prefix = `${dir}/`;
      return [...new Set(Object.keys(files).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]))];
    },
    async readFile(path) {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`);
      return files[path];
    },
    async writeFile(path, content) {
      files[path] = content;
    },
    async mkdir() {},
  };
}

function memoryCacheFs(): CacheFs {
  const files: Record<string, string> = {};
  return { readFile: async (p) => files[p] ?? null, writeFile: async (p, c) => void (files[p] = c) };
}

const object = (key: string) => ({
  type: "object", properties: { [key]: { type: "string", minLength: 1 } }, required: [key], additionalProperties: false,
});

const skillFiles: Record<string, string> = {
  "/skills/planning/skill.json": JSON.stringify({ kind: "planning", name: "planning" }),
  "/skills/planning/SKILL.md": "Split the workflow into small tasks.",
  "/skills/flow/skill.json": JSON.stringify({ kind: "plan", name: "flow", outputSkill: "write-resume" }),
  "/skills/flow/SKILL.md": "Read the job description, then write the resume.",
  "/skills/write-resume/skill.json": JSON.stringify({
    kind: "step", name: "write-resume", description: "Write the resume.", maxSteps: 3, output: object("typstSource"),
    tools: ["list_experiences", "get_highlights", "get_profile", "get_template", "compile_document"],
  }),
  "/skills/write-resume/SKILL.md": "Write the resume from the saved data.",
};

const data: ResumeData = {
  listExperiences: async () => [],
  getHighlights: async () => [],
  getProfile: async () => ({ name: "", phone: "", email: "", location: "", github: "", linkedin: "", educations: [], skills: [] }),
  getTemplateSource: async () => null,
};

const page = "Backend engineer. ".repeat(1500); // longer than the tool-result limit once wrapped in JSON

const tools = buildResumeTools({
  data,
  engine: { compileToSvg: async () => ({ svg: "", pageCount: 1 }), measureAutoHeight: async () => null, countBodyChars: () => 0 },
  fetch: (async () => new Response(page, { headers: { "content-type": "text/plain" } })) as typeof fetch,
  lookup: async (host) => (host === "intranet.example.com" ? ["10.0.0.5"] : ["93.184.216.34"]),
});

const plan = {
  tasks: [
    { index: 1, title: "read the JD", instruction: "Fetch the job description.", dependsOn: [] },
    { index: 2, title: "write", instruction: "Write the resume.", dependsOn: [1] },
  ],
};
const readJd = {
  name: "fetch-jd", description: "Fetch the job description.", tools: ["fetch_url"], maxSteps: 2,
  output: object("jdText"), references: [], prompt: "Fetch the page with fetch_url and submit its text.",
};
const bindings = [{ index: 1, skill: "fetch-jd" }, { index: 2, skill: "write-resume" }];

function script(): LlmResponse[] {
  return [
    res([tc("submit_plan", plan)]),
    // the first resolution gives the generated skill a personal-data tool next to the network tool
    res([tc("submit_resolution", { bindings, generated: [{ ...readJd, tools: ["fetch_url", "get_profile"] }] })]),
    res([tc("submit_resolution", { bindings, generated: [readJd] })]),
    // task 1: an internal address, an unsupported scheme, a truncated page and a tool outside the whitelist
    res([
      tc("fetch_url", { url: "https://intranet.example.com/job" }), tc("fetch_url", { url: "ftp://jobs.example.com/1" }),
      tc("fetch_url", { url: "not a url" }), tc("fetch_url", { url: "https://jobs.example.com/1" }), tc("get_profile", {}),
    ]),
    res([tc("submit_result", { jdText: "" })]),
    res([tc("submit_result", { jdText: "Backend engineer." })]),
    // task 2: unknown ids, repeated fields and a missing template
    res([
      tc("get_highlights", { ids: ["nope"], fields: ["title"] }),
      tc("get_highlights", { ids: ["h1"], fields: ["title", "title"] }),
      tc("get_template", {}),
    ]),
    res([tc("submit_result", { typstSource: "= Resume" })]),
  ];
}

describe("prompts the resume tools send to the model", () => {
  it("contain no Chinese text when the skills and inputs are English", async () => {
    const llm = scriptedLlm(script());
    const runtime = new AgentRuntime({
      llm,
      tools,
      skillStore: new SkillStore(["/skills"], memorySkillFs({ ...skillFiles })),
      planCache: new PlanCache("/cache", memoryCacheFs()),
      bus: new EventBus({ capacity: 1000, now: () => new Date(0) }),
      flags: { maxConcurrency: 1, forceReplan: true, logResultMap: false, eventQueueCapacity: 1000 },
      log: () => undefined,
      generatedSkillPolicy: RESUME_SKILL_POLICY,
    });

    const result = await runtime.runPlan("flow", { jdText: "https://jobs.example.com/1", jdIsUrl: true, templateId: "t-gone" });
    expect(result).toMatchObject({ status: "succeeded", output: { typstSource: "= Resume" } });
    expect(llm.requests).toHaveLength(8);

    const sent = llm.requests.map((r) => JSON.stringify({ messages: r.messages, tools: r.tools }));
    const all = sent.join("\n");
    for (const marker of [
      "together with", "private-network address", "Only http and https", "Not a valid link", "[Truncated",
      "not among the tools", "does not match the required format", "step limit",
      "No highlights were found", "fields must not contain duplicates", "The template does not exist",
      "Fetch specific highlights", "Compile a Typst document",
    ]) {
      expect(all, marker).toContain(marker);
    }
    sent.forEach((text, i) => expect(CJK.test(text), `request ${i}: ${text.match(/.{0,40}[一-鿿].{0,40}/)?.[0]}`).toBe(false));
  });
});

const assistantFiles: Record<string, string> = {
  ...skillFiles,
  "/skills/guide/skill.json": JSON.stringify({ kind: "knowledge", name: "guide", description: "How to write." }),
  "/skills/guide/SKILL.md": "Write short sentences.",
  "/skills/write-resume/skill.json": JSON.stringify({
    kind: "step", name: "write-resume", description: "Write the resume.", maxSteps: 3, output: object("typstSource"),
    tools: ["get_profile"], references: ["guide"],
  }),
  "/skills/assistant/skill.json": JSON.stringify({
    kind: "step", name: "assistant", description: "Answer the user's message about the skills.", maxSteps: 8,
    output: object("reply"), tools: ["list_skills", "read_skill", "write_skill", "delete_skill"],
  }),
  "/skills/assistant/SKILL.md": "Maintain the app's skills.",
};

/** A folder exists when a file is under it; no links. */
function memoryDirs(files: Record<string, string>): SkillDirFs {
  return {
    async realpath(path) {
      if (path === "/skills" || path in files || Object.keys(files).some((p) => p.startsWith(`${path}/`))) return path;
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
    },
    async removeDir(path) {
      for (const p of Object.keys(files)) if (p.startsWith(`${path}/`)) delete files[p];
    },
  };
}

describe("prompts the assistant's skill tools send to the model", () => {
  it("contain no Chinese text when the skills and inputs are English, refusals included", async () => {
    const files = { ...assistantFiles };
    const fs = memorySkillFs(files);
    const llm = scriptedLlm([
      res([tc("list_skills", {}), tc("read_skill", { name: "write-resume" }), tc("read_skill", { name: "gone" })]),
      res([
        tc("write_skill", { name: "write-resume", skillJson: { kind: "step", name: "write-resume", description: "x", output: object("typstSource"), tools: ["write_skill"] } }),
        tc("write_skill", { name: "write-resume", skillJson: { kind: "step", name: "write-resume" } }),
        tc("write_skill", { name: "../escape", skillMd: "x" }),
        tc("write_skill", { name: "new-one", skillMd: "x" }),
        tc("delete_skill", { name: "guide" }),
        tc("write_skill", { name: "alpha" }),
      ]),
      res([tc("submit_result", { reply: "Nothing was changed." })]),
    ]);
    const tools = buildAssistantTools({ roots: { builtIn: "/skills", user: "/skills" }, fs, dirs: memoryDirs(files), resumeTools: buildResumeTools({
      data, engine: { compileToSvg: async () => ({ svg: "", pageCount: 1 }), measureAutoHeight: async () => null, countBodyChars: () => 0 },
      fetch: (async () => new Response("")) as typeof fetch, lookup: async () => [],
    }).list() });
    const runtime = new AgentRuntime({
      llm, tools,
      skillStore: new SkillStore(["/skills"], onlySkill("assistant")(fs, ["/skills"])),
      planCache: new PlanCache("/cache", memoryCacheFs()),
      bus: new EventBus({ capacity: 1000, now: () => new Date(0) }),
      flags: { maxConcurrency: 1, forceReplan: true, logResultMap: false, eventQueueCapacity: 1000 },
      log: () => undefined,
    });

    const result = await runtime.runSingleTask("assistant", { message: "Change the skills.", mentionedSkills: ["write-resume"] }, [
      { role: "user", content: "Which skills are there?" }, { role: "assistant", content: "Six." },
    ]);
    expect(result).toMatchObject({ status: "succeeded", output: { reply: "Nothing was changed." } });

    const sent = llm.requests.map((r) => JSON.stringify({ messages: r.messages, tools: r.tools }));
    const all = sent.join("\n");
    for (const marker of [
      "List every skill of the app", "There is no skill named", "which does not exist", "does not match the skill format",
      "not a valid skill name", "a new skill needs both", "is still needed by", "Invalid tool arguments",
    ]) {
      expect(all, marker).toContain(marker);
    }
    sent.forEach((text, i) => expect(CJK.test(text), `request ${i}: ${text.match(/.{0,40}[一-鿿].{0,40}/)?.[0]}`).toBe(false));
  });
});
