import { describe, it, expect, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { loadMigrationFiles } from "@/lib/database/connect";
import { applyMigrations, libsqlExecutor } from "@/lib/database/core.mjs";
import {
  AgentRuntime, EventBus, PlanCache, SkillStore,
  type CacheFs, type LlmClient, type LlmRequest, type LlmResponse, type PlanTask, type SkillSet,
} from "@/lib/framework";
import { computeCacheKey } from "@/lib/framework/planCache";
import { createSkillFs, onlySkill, withoutSkill } from "./runtime";
import { ASSISTANT_SKILL } from "./skillCatalog";
import { buildResumeTools, type ResumeToolDeps } from "./tools";
import { buildAssistantTools, nodeSkillDirFs, SKILL_TOOL_NAMES } from "./tools/skillAdminTools";
import { failureError, runGeneration, runRefine } from "./resumeWorkflow";
import { RESUME_SKILL_POLICY } from "./tools/policy";
import type { TypstEngine } from "./typstCheck";

// The one test that reads the real disk: the repository's own skills/ folder, read-only.
const skillsDir = path.join(process.cwd(), "skills");
const load = () => new SkillStore([skillsDir], createSkillFs()).load();

const SAVED_BULLET_SENTENCE =
  "For each bullet, use the highlight's resumeBullet exactly as get_highlights returns it: the only change allowed is light rewording toward the JD's terms, and never add content that is not in resumeBullet.";

const WRITING_TOOLS = ["compile_resume_draft", "list_supplementary_highlights"];
const REFINE_TOOLS = ["get_template", "get_highlights", ...WRITING_TOOLS];


const SUPPLEMENTARY_RULE =
  "Call `list_supplementary_highlights` only when a compile result shows the document is under-filled according to the length requirements given in the task guidance; never call it in any other situation.";

const KEEP_BULLET_SENTENCE =
  "Set `resumeBullet` to the bullet's text copied character for character: remove only the leading list marker and the whitespace around the text, and join an item that was hard-wrapped across several lines back into one line with single spaces; change nothing else.";

const FULL_EXTRACTION_SENTENCE =
  "Path B: for each narrative part, extract its highlights with the complete method of steps 4 and 5, including writing `resumeBullet` with the bullet writing method.";

const KEPT_BULLET_REVISION_SENTENCE =
  "A `resumeBullet` that is a finished bullet copied from `rawInput` is rewritten only when the user's message explicitly asks to rewrite that bullet.";

/** CJK strings in skill files that are deliberate literal examples (file -> reason). None today. */
const CJK_EXCEPTIONS: Record<string, string> = {};

// ---------- scripted model ----------

type ScriptedLlm = LlmClient & { toolsOfferedTo(skill: string): string[] };

function call(name: string, args: unknown): LlmResponse {
  return { text: "", toolCalls: [{ id: `${name}-1`, name, args }], inputTokens: 10, outputTokens: 5 };
}
async function verifySavedResume(typstSource: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "resume-agent-final-"));
  const url = `file:${path.join(dir, "test.db")}`;
  vi.stubEnv("RESUME_AGENT_DATA_DIR", dir);
  vi.stubEnv("RESUME_STORAGE_DIR", dir);
  vi.stubEnv("TURSO_DATABASE_URL", "");
  vi.stubEnv("DATABASE_URL", url);
  const { prisma } = await import("@/lib/db");
  try {
    const client = createClient({ url });
    try {
      await applyMigrations(libsqlExecutor(client), loadMigrationFiles(process.cwd()));
    } finally {
      client.close();
    }

    const { POST } = await import("@/app/api/resumes/route");
    const { GET: readResume } = await import("@/app/api/resumes/[id]/route");
    const { PUT: savePdf, GET: downloadPdf } = await import("@/app/api/resumes/[id]/pdf/route");
    const request = new Request("http://localhost/api/resumes", {
      method: "POST",
      body: JSON.stringify({ label: "Fitted resume", jdSource: "Engineer", typstSource }),
    });
    const created = await POST(request);
    expect(created.status).toBe(200);
    const { id } = await created.json();
    const detailUrl = `http://localhost/api/resumes/${id}`;
    const params = { params: Promise.resolve({ id }) };
    const detail = await readResume(new Request(detailUrl), params);
    expect(detail.status).toBe(200);
    const saved = await detail.json();
    expect(saved.typstSource).toBe(typstSource);

    vi.stubGlobal("fetch", async (resource: string) => {
      const filename = resource.replace(/^\/typst\//, "");
      const packageName = filename === "typst_ts_web_compiler_bg.wasm" ? "typst-ts-web-compiler" : "typst-ts-renderer";
      if (resource !== `/typst/${filename}` || !["typst_ts_web_compiler_bg.wasm", "typst_ts_renderer_bg.wasm"].includes(filename)) {
        throw new Error(`Unexpected fetch during local Typst compilation: ${resource}`);
      }
      const wasm = await readFile(path.join(process.cwd(), "node_modules", "@myriaddreamin", packageName, "pkg", filename));
      return new Response(new Uint8Array(wasm), { headers: { "Content-Type": "application/wasm" } });
    });
    // Use the browser PDF compiler with an installed font in place of its remote font assets.
    const { $typst, TypstSnippet } = await import("@myriaddreamin/typst.ts/contrib/snippet");
    const font = await readFile(path.join(process.cwd(), "node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf"));
    $typst.use(TypstSnippet.disableDefaultFontAssets(), TypstSnippet.preloadFontData(new Uint8Array(font)));
    const { compileTypstPdf } = await import("@/lib/typstClient");
    const pdf = new Uint8Array(await compileTypstPdf(saved.typstSource));
    expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe("%PDF-");
    const uploaded = await savePdf(new Request(`${detailUrl}/pdf`, {
      method: "PUT", body: pdf, headers: { "Content-Type": "application/pdf" },
    }), params);
    expect(uploaded.status).toBe(200);
    const downloaded = await downloadPdf(new Request(`${detailUrl}/pdf`), params);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(pdf);
  } finally {
    await prisma.$disconnect();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}

const planCall = (tasks: PlanTask[]) => call("submit_plan", { tasks });
const resolutionCall = (bindings: Record<number, string>) =>
  call("submit_resolution", {
    bindings: Object.entries(bindings).map(([index, skill]) => ({ index: Number(index), skill })),
    generated: [],
  });
const submit = (output: unknown) => call("submit_result", output);

function firstLine(prompt: string): string {
  return prompt.split("\n").find((line) => line.trim() !== "")!.trim();
}

/**
 * Answers the first calls in order (planning, resolution); after that, by the step skill whose
 * prompt's first line appears in the request's initial user message (tasks may run concurrently).
 */
function scriptedLlm(ordered: LlmResponse[], bySkill: Record<string, LlmResponse>, set: SkillSet): ScriptedLlm {
  const offered = new Map<string, string[]>();
  let next = 0;
  return {
    async complete(request: LlmRequest) {
      if (next < ordered.length) return ordered[next++];
      const guidance = request.messages.find((m) => m.role === "user")?.content ?? "";
      const matches = [...Object.keys(bySkill), ...(bySkill["generate-resume"] ? ["fit-resume"] : [])].filter((name) => guidance.includes(firstLine(set.steps.get(name)!.prompt)));
      if (matches.length !== 1) throw new Error(`cannot tell which skill is asking: ${matches.join(", ")}`);
      const skill = matches[0];
      offered.set(skill, request.tools.map((t) => t.name));
      if (skill === "fit-resume") {
        const input = JSON.parse(guidance.match(/Run input:\n(.*)/)?.[1] ?? "{}");
        const compile = request.messages.find((message) => message.role === "tool" && message.toolCallId.startsWith("compile_resume_draft-"));
        if (compile?.role !== "tool") {
          return call("compile_resume_draft", {
            draftId: input.draftId, file_path: "resume.typ", old_string: "= Resume",
            new_string: "= Fitted Resume", highlightIds: input.highlightIds,
          });
        }
        const { draftId } = JSON.parse(compile.content);
        return submit({ draftId, company: input.company, role: input.role, explanation: input.explanation, highlightIds: input.highlightIds });
      }
      if (skill === "generate-resume" || skill === "refine-resume") {
        const compiles = request.messages.filter((message) => message.role === "tool" && message.toolCallId.startsWith("compile_resume_draft-"));
        const compile = compiles.at(-1);
        if (compile?.role !== "tool") {
          return call("compile_resume_draft", skill === "generate-resume" ? { source: resume.typstSource + "\n" } : {});
        }
        const { draftId } = JSON.parse(compile.content);
        if (skill === "refine-resume" && compiles.length === 1) {
          return call("compile_resume_draft", { draftId, file_path: "resume.typ", old_string: "= Old", new_string: resume.typstSource });
        }
        return submit({ draftId, company: resume.company, role: resume.role, explanation: resume.explanation, ...(skill === "generate-resume" ? { highlightIds: [] } : {}) });
      }
      return bySkill[skill];
    },
    toolsOfferedTo: (skill) => offered.get(skill) ?? [],
  };
}

function memoryCacheFs(): CacheFs {
  const files: Record<string, string> = {};
  return {
    readFile: async (p) => (p in files ? files[p] : null),
    writeFile: async (p, content) => {
      files[p] = content;
    },
  };
}

function fakeToolDeps(): ResumeToolDeps {
  const engine: TypstEngine = {
    compileToSvg: async () => ({ svg: `<g class="typst-page" data-page-height="792"></g>`, pageCount: 1 }),
    measureAutoHeight: async () => 720,
    countBodyChars: (s) => s.length,
  };
  return {
    data: {
      listExperiences: async () => [],
      getHighlights: async () => [],
      getProfile: async () => ({
        name: "", phone: "", email: "", location: "", github: "", linkedin: "", educations: [], skills: [],
      }),
      getTemplateSource: async () => "= Template",
    },
    engine,
    fetch: async () => {
      throw new Error("no network in tests");
    },
    lookup: async () => [],
  };
}

/** A resume run, built as the app builds it: the resume registry, and every skill but the assistant's. */
function makeRuntime(llm: LlmClient, deps = fakeToolDeps(), planCache = new PlanCache("/cache", memoryCacheFs())) {
  const tools = buildResumeTools(deps);
  const runtime = new AgentRuntime({
    llm, tools, resolveSubmission: tools.resolveSubmission,
    skillStore: new SkillStore([skillsDir], withoutSkill(ASSISTANT_SKILL)(createSkillFs(), [skillsDir])),
    planCache, bus: new EventBus({ capacity: 1000 }),
    flags: { maxConcurrency: 3, forceReplan: false, logResultMap: false, eventQueueCapacity: 1000 },
    generatedSkillPolicy: RESUME_SKILL_POLICY, log: () => {},
  });
  return Object.assign(runtime, { resumeDrafts: tools.resumeDrafts });
}

const extraction = {
  reply: "第 1 条缺少数字:迁移后每天少丢多少条消息?",
  highlights: [{
    title: "迁移消息队列", situation: "旧队列丢消息", task: "负责迁移", action: "迁到 Kafka", result: "不再丢消息",
    quantify: "", resumeBullet: "Migrated the message queue to Kafka", tags: ["backend"], skills: ["Kafka"],
  }],
};
const extractionInput = {
  experience: { type: "intern", title: "后端实习", org: "Acme", rawInput: "把队列迁到了 Kafka" },
  message: "", currentHighlights: [], mentionedIndexes: [],
};

const resume = { typstSource: "= Resume", company: "Acme", role: "Backend Engineer", explanation: "说明" };

const fiveSteps: PlanTask[] = [
  { index: 1, title: "分析 JD", instruction: "分析 JD", dependsOn: [] },
  { index: 2, title: "选定亮点", instruction: "选定亮点", dependsOn: [1] },
  { index: 3, title: "生成简历", instruction: "生成简历", dependsOn: [1, 2] },
  { index: 4, title: "排版", instruction: "排版", dependsOn: [3] },
  { index: 5, title: "检查", instruction: "检查", dependsOn: [4] },
];
const fiveBindings = { 1: "analyze-jd", 2: "select-highlights", 3: "generate-resume", 4: "fit-resume", 5: "review-resume" };

// ---------- tests ----------

describe("built-in skills", () => {
  it("loads the planning skill, the resume-generation plan and the six knowledge skills", async () => {
    const set = await load();
    expect(set.planning?.name).toBe("planning");
    expect(set.plans.get("resume-generation")?.outputSkill).toBe("fit-resume");
    expect([...set.knowledge.keys()].sort()).toEqual(
      ["resume-bullet-writing", "resume-highlight-extraction", "resume-jd-reading", "resume-one-page-fitting",
        "resume-typst-writing", "star-q-extraction"],
    );
  });

  it.each([
    ["analyze-jd", "fast", 3, ["fetch_url"], ["resume-jd-reading"]],
    ["select-highlights", "standard", 4, [], ["resume-jd-reading"]],
    ["generate-resume", "strong", 4, ["compile_resume_draft"], ["resume-typst-writing"]],
    ["fit-resume", "standard", 7, WRITING_TOOLS, ["resume-one-page-fitting"]],
    ["review-resume", "fast", 3, [], []],
    ["refine-resume", "strong", 12, REFINE_TOOLS,
      ["resume-typst-writing", "resume-bullet-writing", "resume-one-page-fitting"]],
    ["extract-highlights", "strong", 3, [], ["resume-highlight-extraction", "star-q-extraction", "resume-bullet-writing"]],
  ])("configures %s as designed", async (name, modelTier, maxSteps, tools, references) => {
    expect((await load()).steps.get(name)).toMatchObject({ modelTier, maxSteps, tools, references, generated: false });
  });

  it("configures the assistant as designed", async () => {
    expect((await load()).steps.get(ASSISTANT_SKILL)).toMatchObject({
      modelTier: "strong", maxSteps: 10, tools: SKILL_TOOL_NAMES, references: [], generated: false,
    });
  });

  it("pins the refinement highlight columns to the saved bullet", async () => {
    expect((await load()).steps.get("refine-resume")!.toolArgs).toMatchObject({
      get_highlights: { fields: ["title", "resumeBullet", "tags", "skills"] },
    });
  });

  it.each(["generate-resume", "refine-resume"])("tells %s to use the saved bullet as written", async (name) => {
    expect((await load()).steps.get(name)!.prompt).toContain(name === "generate-resume" ? SAVED_BULLET_SENTENCE.replace("as get_highlights returns it", "as provided in the run input") : SAVED_BULLET_SENTENCE);
  });

  it("keeps personal values out of a template fetched during refinement", async () => {
    expect((await load()).steps.get("refine-resume")!.toolArgs).toMatchObject({ get_template: { prefillPersonalFields: false } });
  });

  it("no longer ships the survey-experiences step", async () => {
    expect((await load()).steps.has("survey-experiences")).toBe(false);
  });

  it("no longer ships the read-jd step", async () => {
    expect((await load()).steps.has("read-jd")).toBe(false);
  });

  it("lists five steps in the resume-generation plan", async () => {
    const prompt = (await load()).plans.get("resume-generation")!.prompt;
    expect(prompt.match(/^\d+\. /gm)).toEqual(["1. ", "2. ", "3. ", "4. ", "5. "]);
  });

  it("gives JD analysis the submitted link and its reading tool", async () => {
    const skill = (await load()).steps.get("analyze-jd")!;
    expect(skill.inputFields).toContain("jdIsUrl");
    expect(skill.tools).toContain("fetch_url");
  });

  it.each(["fit-resume", "refine-resume"])("lets %s fetch supplementary highlights only when under-filled", async (name) => {
    expect((await load()).steps.get(name)!.prompt).toContain(name === "fit-resume" ? "only when the compile measurements show meaningful room" : SUPPLEMENTARY_RULE);
  });

  it("tells select-highlights to use the prepared experiences", async () => {
    expect((await load()).steps.get("select-highlights")!.prompt).toContain("Read the run input's `experiences`");
  });

  it("narrows review-resume to conformance with the template", async () => {
    expect((await load()).steps.get("review-resume")!.prompt).toMatch(/never check facts/i);
  });

  it("refers to no removed step or experience overview in any prompt", async () => {
    const set = await load();
    for (const skill of [set.planning!, ...set.plans.values(), ...set.steps.values(), ...set.knowledge.values()]) {
      expect(skill.kind === "knowledge" ? await skill.readPrompt() : skill.prompt, skill.name).not.toMatch(/survey|experience summaries|experience overview/i);
    }
  });

  it("does not tell the writing steps to submit a sanitizedSource that may be absent", async () => {
    const set = await load();
    for (const name of ["generate-resume", "refine-resume"]) {
      expect(set.steps.get(name)!.prompt, name).not.toMatch(/submit the `sanitizedSource`/);
    }
  });

  it("pins the highlight columns in every step skill that can fetch highlights", async () => {
    for (const skill of (await load()).steps.values()) {
      if (!skill.tools.includes("get_highlights")) continue;
      expect(skill.toolArgs?.get_highlights?.fields, skill.name).toEqual(expect.any(Array));
    }
  });

  it("gives the model no say over which columns to fetch and no customisation notes", async () => {
    for (const skill of (await load()).steps.values()) {
      expect(skill.prompt, skill.name).not.toMatch(/fields|can be changed|to change this|you can decide|可修改|如需改为|你可以改成|你可以决定/i);
    }
  });

  it("offers the model no options in the planning, plan and step prompts", async () => {
    const set = await load();
    for (const skill of [set.planning!, ...set.plans.values(), ...set.steps.values()]) {
      expect(skill.prompt, skill.name).not.toMatch(
        /optionally|you may (decide|choose)|if you prefer|feel free to|you can change|可选|可以选择|如有需要/i,
      );
    }
  });

  it("writes every skill file in English", async () => {
    const entries = await readdir(skillsDir, { withFileTypes: true });
    const files = entries.filter((e) => e.isDirectory()).flatMap((d) => [`${d.name}/SKILL.md`, `${d.name}/skill.json`]);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      if (file in CJK_EXCEPTIONS) continue;
      expect(await readFile(path.join(skillsDir, file), "utf8"), file).not.toMatch(/[一-鿿]/);
    }
  });

  it("ignores the human-only README in the skills root", async () => {
    const set = await load();
    expect([...set.steps.keys(), ...set.knowledge.keys(), ...set.plans.keys()]).not.toContain("README.md");
  });

  it("keeps page-length rules in the one-page knowledge skill only", async () => {
    const set = await load();
    const others = [set.planning!, ...set.plans.values(), ...set.steps.values(),
      ...[...set.knowledge.values()].filter((k) => k.name !== "resume-one-page-fitting")];
    for (const skill of others) {
      // The assistant names the one skill where page rules belong; nothing else about pages is allowed in it.
      const prompt = skill.kind === "knowledge" ? await skill.readPrompt() : skill.prompt;
      const text = skill.name === ASSISTANT_SKILL ? prompt.replaceAll("resume-one-page-fitting", "") : prompt;
      expect(text, skill.name).not.toMatch(/一页|单页|one[- ]page|single[- ]page/i);
    }
  });

  it("names no fixed language for user-visible text: every skill that writes some reads the run's `language`", async () => {
    const set = await load();
    for (const skill of [set.planning!, ...set.plans.values(), ...set.steps.values(), ...set.knowledge.values()]) {
      expect(skill.kind === "knowledge" ? await skill.readPrompt() : skill.prompt, skill.name).not.toMatch(/\bChinese\b/);
    }
    expect(set.planning!.prompt).toContain("the language named by `language` in the planning input");
    for (const name of ["analyze-jd", "select-highlights", "generate-resume", "review-resume", "refine-resume", "extract-highlights"]) {
      expect(set.steps.get(name)!.prompt, name).toContain("the language named by the run input's `language`");
    }
    expect(set.steps.get(ASSISTANT_SKILL)!.prompt).toContain("the language named by `language`");
    for (const name of ["generate-resume", "refine-resume"]) {
      expect(set.steps.get(name)!.prompt, name).toContain("`language` applies to `explanation` only, never to the resume source.");
    }
  });

  it.each(["Chinese", "English"])("shows the %s interface language to the planner and to every task of the built-in plan", async (language) => {
    const set = await load();
    const scripted = scriptedLlm([planCall(fiveSteps), resolutionCall(fiveBindings)], {
      "analyze-jd": submit({ company: "Acme", role: "Backend Engineer", keywords: ["Go"], requirements: [] }),
      "select-highlights": submit({ selections: [] }),
      "generate-resume": submit(resume),
      "review-resume": submit({ issues: [] }),
    }, set);
    const requests: LlmRequest[] = [];
    const llm: LlmClient = { complete: async (request) => { requests.push(request); return scripted.complete(request); } };
    const input = { jdText: "x", jdIsUrl: false, templateId: "t1", language };
    const deps = fakeToolDeps();
    const runtime = makeRuntime(llm, deps);
    const result = await runGeneration({ ...input, language: language as "Chinese" | "English" }, { ...deps, runtime, resumeDrafts: runtime.resumeDrafts });
    expect(result.status).toBe("succeeded");
    const lastUserText = (r: LlmRequest) => r.messages.filter((m) => m.role === "user").at(-1)!.content;
    const [planning, resolution, ...tasks] = requests.map(lastUserText);
    expect(planning).toContain(`Planning input:\n{"language":"${language}"}`);
    expect(resolution).not.toContain("Planning input");
    expect(tasks).toHaveLength(7);
    expect(tasks.filter((text) => text.includes('"jdText"'))).toHaveLength(1);
    for (const text of tasks) expect(text).toContain(`"language":"${language}"`);
  });

  it("recovers from a rejected fit edit, reviews the selected version and saves its Typst and PDF", async () => {
    const set = await load();
    const llm = scriptedLlm([
      planCall(fiveSteps),
      resolutionCall(fiveBindings),
    ], {
      "analyze-jd": submit({ company: "Acme", role: "Backend Engineer", keywords: ["Go"], requirements: ["3 年经验"] }),
      "select-highlights": submit({ selections: [] }),
      "generate-resume": submit(resume),
      "review-resume": submit({ issues: [] }),
    }, set);
    const deps = fakeToolDeps();
    deps.engine.compileToSvg = async (source) => ({
      svg: '<g class="typst-page" data-page-height="792"></g>',
      pageCount: source.includes("Fitted") ? 1 : 2,
    });
    const requests: LlmRequest[] = [];
    const runtime = makeRuntime({
      async complete(request) {
        requests.push(request);
        const response = await llm.complete(request);
        const editing = response.toolCalls?.find(({ name }) => name === "compile_resume_draft");
        const isFit = request.tools.some(({ name }) => name === "list_supplementary_highlights");
        const hasError = request.messages.some((message) => message.role === "tool" && message.toolCallId === "rejected-edit");
        if (isFit && editing && !hasError) {
          return { ...response, toolCalls: [{
            ...editing, id: "rejected-edit", args: { ...editing.args as object, old_string: "Stale text" },
          }] };
        }
        return response;
      },
    }, deps);
    const result = await runGeneration({ jdText: "x", jdIsUrl: false, templateId: "t1", language: "English" },
      { ...deps, runtime, resumeDrafts: runtime.resumeDrafts });
    expect(result).toMatchObject({ status: "succeeded", typstSource: "= Fitted Resume\n", pageCount: 1 });
    if (!result.typstSource) throw new Error("The selected resume is unavailable.");
    expect(requests.some(({ messages }) => messages.some((message) =>
      message.role === "tool" && message.toolCallId === "rejected-edit" && message.content.includes("does not match"),
    ))).toBe(true);
    await verifySavedResume(result.typstSource);
    const fit = requests.find((request) => request.tools.some(({ name }) => name === "list_supplementary_highlights"));
    const fitText = fit?.messages.at(-1)?.content ?? "";
    expect(fit?.messages.map(({ role }) => role)).toEqual(["system", "user"]);
    expect(fitText).toContain('"authoredSource":"= Resume\\n"');
    expect(fitText).toContain('"pageCount":2');
    expect(fitText).not.toMatch(/templateSource|"selections"|"experiences"/);
    const review = requests.at(-1)?.messages.at(-1)?.content ?? "";
    expect(review).toContain('"typstSource":"= Fitted Resume\\n"');
    expect(review).not.toContain('"draftId"');
    expect(llm.toolsOfferedTo("generate-resume")).toEqual(["compile_resume_draft", "submit_result"]);
    expect(llm.toolsOfferedTo("analyze-jd")).toEqual(["fetch_url", "read_knowledge", "submit_result"]);
  });

  it("replans a cached four-task graph and reuses the five-task plan on the next run", async () => {
    const deps = fakeToolDeps();
    deps.engine.measureAutoHeight = async () => 768;
    const fs = memoryCacheFs();
    const cache = new PlanCache("/cache", fs);
    const planName = "resume-generation";
    const planningInput = { language: "English" };
    const set = await new SkillStore([skillsDir], withoutSkill(ASSISTANT_SKILL)(createSkillFs(), [skillsDir])).load();
    const tools = buildResumeTools(deps);
    const key = computeCacheKey(planName, set, tools.list(), planningInput);
    const oldTasks = [...fiveSteps.slice(0, 3), { ...fiveSteps[4], index: 4, dependsOn: [3] }];
    await cache.set(planName, {
      key, plan: { tasks: oldTasks }, bindings: { 1: "analyze-jd", 2: "select-highlights", 3: "generate-resume", 4: "review-resume" },
    });

    const missingWritingDependency = fiveSteps.map((task) => task.index === 4 ? { ...task, dependsOn: [2] } : task);
    const wrongBindings = { ...fiveBindings, 3: "review-resume", 5: "generate-resume" };
    const script = scriptedLlm([
      planCall(missingWritingDependency), planCall(fiveSteps),
      resolutionCall(wrongBindings), resolutionCall(fiveBindings),
    ], {
      "analyze-jd": submit({ company: "Acme", role: "Engineer", keywords: [], requirements: [] }),
      "select-highlights": submit({ selections: [] }),
      "generate-resume": submit(resume),
      "review-resume": submit({ issues: [] }),
    }, set);
    const planningCalls: string[] = [];
    const runtime = makeRuntime({
      complete(request) {
        planningCalls.push(...request.tools.map(({ name }) => name).filter((name) => name === "submit_plan" || name === "submit_resolution"));
        return script.complete(request);
      },
    }, deps, cache);
    const input = { jdText: "Engineer", jdIsUrl: false, templateId: "t1", language: "English" as const };
    const workflow = { ...deps, runtime, resumeDrafts: runtime.resumeDrafts };
    for (let i = 0; i < 2; i++) {
      const result = await runGeneration(input, workflow);
      expect(result).toMatchObject({
        status: "succeeded", typstSource: "= Resume\n",
        tasks: expect.arrayContaining([
          expect.objectContaining({ skill: "fit-resume", status: "succeeded", inputTokens: 0, outputTokens: 0 }),
        ]),
      });
    }
    expect(planningCalls).toEqual(["submit_plan", "submit_plan", "submit_resolution", "submit_resolution"]);
    expect(script.toolsOfferedTo("fit-resume")).toEqual([]);
    expect((await cache.get(planName, key))?.bindings).toEqual(fiveBindings);
  });

  it("projects the actual generation requests to short IDs and one selected experience header", async () => {
    const deps = fakeToolDeps();
    const experience = {
      id: "stored-experience-uuid", title: "Developer", org: "Sample Org", type: "intern",
      startDate: "2024-01", endDate: "2024-12", location: "",
    };
    const ids = ["stored-highlight-uuid-one", "stored-highlight-uuid-two"];
    deps.data.listExperiences = async () => [{
      ...experience,
      highlights: ids.map((id) => ({ id, title: "Go work", summary: "Saved bullet", tags: [], skills: [] })),
    }];
    deps.data.getHighlights = async (requested) => {
      expect(requested).toEqual(ids);
      return requested.map((id) => ({ id, experience, resumeBullet: "Saved bullet" }));
    };
    const scripted = scriptedLlm([planCall(fiveSteps), resolutionCall(fiveBindings)], {
      "analyze-jd": submit({ company: "Acme", role: "Engineer", keywords: ["Go"], requirements: [] }),
      "select-highlights": submit({ selections: [
        { highlightId: "h1", reason: "Matches Go" },
        { highlightId: "h2", reason: "Matches APIs" },
      ] }),
      "generate-resume": submit(resume),
      "review-resume": submit({ issues: [] }),
    }, await load());
    const requests: LlmRequest[] = [];
    const runtime = makeRuntime({
      complete(request) {
        requests.push(request);
        return scripted.complete(request);
      },
    }, deps);
    const result = await runGeneration(
      { jdText: "Go engineer", jdIsUrl: false, templateId: "t1", language: "English" },
      { ...deps, runtime, resumeDrafts: runtime.resumeDrafts },
    );
    expect(result.status).toBe("succeeded");
    const writing = requests.find((request) => request.tools.some(({ name }) => name === "compile_resume_draft"));
    const text = writing?.messages.find(({ role }) => role === "user")?.content ?? "";
    expect(text).toContain('"id":"h1","resumeBullet":"Saved bullet","reason":"Matches Go"');
    expect(text).toContain('"keywords":["Go"]');
    expect(text.match(/"org":"Sample Org"/g)).toHaveLength(1);
    expect(text).not.toContain('"selections"');
    expect(JSON.stringify(requests)).not.toContain("stored-experience-uuid");
    expect(JSON.stringify(requests)).not.toContain("stored-highlight-uuid");
    expect(scripted.toolsOfferedTo("select-highlights")).toEqual(["submit_result"]);
  });

  it.each([200, 429])("reads a job link inside the analysis loop (HTTP %i)", async (status) => {
    const url = "https://jobs.example.com/1";
    const analysis = { company: "Acme", role: "Engineer", keywords: [], requirements: [] };
    const llm: LlmClient = {
      async complete(request) {
        const observation = request.messages.at(-1);
        if (observation?.role !== "tool") return submit(analysis);
        if (observation.content.includes("before submitting")) return call("fetch_url", { url });
        expect(observation.content).toContain(status === 200 ? "Hiring an Engineer" : "429");
        return submit(analysis);
      },
    };
    const runtime = makeRuntime(llm, {
      ...fakeToolDeps(), lookup: async () => ["93.184.216.34"],
      fetch: async () => new Response("Hiring an Engineer", { status }),
    });
    const run = await runtime.runSingleTask("analyze-jd", { jdText: url, jdIsUrl: true });
    if (status === 200) expect(run).toMatchObject({ status: "succeeded", output: analysis });
    else expect(run).toMatchObject({ status: "failed", error: { code: "JD_FETCH_RATE_LIMITED" } });
  });

  it("fails the run with the not-a-JD message when analyze-jd reports unusable text", async () => {
    const set = await load();
    const llm = scriptedLlm([planCall(fiveSteps), resolutionCall(fiveBindings)], {
      "analyze-jd": submit({ company: "", role: "", keywords: [], requirements: [] }),
      "select-highlights": submit({ selections: [] }),
      "generate-resume": submit(resume),
      "review-resume": submit({ issues: [] }),
    }, set);
    const input = { jdText: "Log in to continue", jdIsUrl: false, templateId: "t1" };
    const run = await makeRuntime(llm).runPlan("resume-generation", input);
    expect(failureError(run.error, run.resultMap, input)).toEqual({ code: "JD_NOT_RECOGNIZED" });
  });

  it.each([
    ["select-highlights", ["submit_result"]],
    ["review-resume", ["submit_result"]],
  ])("offers %s only its own tools in the built-in plan", async (name, offered) => {
    const set = await load();
    const llm = scriptedLlm([
      planCall(fiveSteps),
      resolutionCall(fiveBindings),
    ], {
      "analyze-jd": submit({ company: "Acme", role: "Engineer", keywords: [], requirements: [] }),
      "select-highlights": submit({ selections: [] }),
      "generate-resume": submit(resume),
      "review-resume": submit({ issues: [] }),
    }, set);
    const deps = fakeToolDeps();
    const runtime = makeRuntime(llm, deps);
    await runGeneration({ jdText: "x", jdIsUrl: false, templateId: "t1", language: "English" }, { ...deps, runtime, resumeDrafts: runtime.resumeDrafts });
    expect(llm.toolsOfferedTo(name)).toEqual(offered);
  });

  it("runs refine-resume as a single task", async () => {
    const llm = scriptedLlm([], { "refine-resume": submit(resume) }, await load());
    const deps = fakeToolDeps();
    const runtime = makeRuntime(llm, deps);
    const result = await runRefine(
      { templateId: "t1", jdText: "x", jdIsUrl: false, currentTypstSource: "= Old", message: "更短一些", language: "Chinese" },
      [], { ...deps, runtime, resumeDrafts: runtime.resumeDrafts },
    );
    expect(result).toMatchObject({ status: "succeeded", ...resume });
  });

  it("runs extract-highlights as a single task that is offered the knowledge and submission tools", async () => {
    const llm = scriptedLlm([], { "extract-highlights": submit(extraction) }, await load());
    const result = await makeRuntime(llm).runSingleTask("extract-highlights", extractionInput, []);
    expect(result).toMatchObject({ status: "succeeded", output: extraction });
    expect(llm.toolsOfferedTo("extract-highlights")).toEqual(["read_knowledge", "submit_result"]);
  });

  it("gives extract-highlights a retry after an invalid submission", async () => {
    const replies = [submit({ reply: "好", highlights: [{ ...extraction.highlights[0], skills: "Kafka" }] }), submit(extraction)];
    const llm: LlmClient = { complete: async () => replies.shift() ?? submit(extraction) };
    const result = await makeRuntime(llm).runSingleTask("extract-highlights", extractionInput, []);
    expect(result).toMatchObject({ status: "succeeded", output: extraction });
  });

  it("tells extract-highlights to copy finished bullets from the raw text as written", async () => {
    expect((await load()).steps.get("extract-highlights")!.prompt).toContain(KEEP_BULLET_SENTENCE);
  });

  it("tells extract-highlights to run the full extraction on a narrative description", async () => {
    expect((await load()).steps.get("extract-highlights")!.prompt).toContain(FULL_EXTRACTION_SENTENCE);
  });

  it("tells extract-highlights to rewrite a kept bullet only on the user's request", async () => {
    expect((await load()).steps.get("extract-highlights")!.prompt).toContain(KEPT_BULLET_REVISION_SENTENCE);
  });

  it("offers the resume resolver no assistant skill", async () => {
    const requests: LlmRequest[] = [];
    const set = await load();
    const inner = scriptedLlm([planCall(fiveSteps), resolutionCall(fiveBindings)], {
      "analyze-jd": submit({ company: "Acme", role: "Backend Engineer", keywords: [], requirements: [] }),
      "select-highlights": submit({ selections: [] }), "generate-resume": submit(resume), "review-resume": submit({ issues: [] }),
    }, set);
    const llm: LlmClient = { complete: (request) => (requests.push(request), inner.complete(request)) };
    await makeRuntime(llm).runPlan("resume-generation", { jdText: "x", jdIsUrl: false, templateId: "t1" });
    const nameEntry = (name: string) => `\\"name\\":\\"${name}\\"`;
    const resolution = JSON.stringify(requests[1].messages);
    expect([resolution.includes(nameEntry("generate-resume")), resolution.includes(nameEntry(ASSISTANT_SKILL))]).toEqual([true, false]);
  });

  it("runs the assistant as a single task with only the skill tools", async () => {
    const llm = scriptedLlm([], { [ASSISTANT_SKILL]: submit({ reply: "共有 19 个 skill。" }) }, await load());
    const runtime = new AgentRuntime({
      llm,
      tools: buildAssistantTools({
        roots: { builtIn: skillsDir, user: skillsDir }, fs: createSkillFs(), dirs: nodeSkillDirFs,
        resumeTools: buildResumeTools(fakeToolDeps()).list(),
      }),
      skillStore: new SkillStore([skillsDir], onlySkill(ASSISTANT_SKILL)(createSkillFs(), [skillsDir])),
      planCache: new PlanCache("/cache", memoryCacheFs()), bus: new EventBus({ capacity: 1000 }),
      flags: { maxConcurrency: 1, forceReplan: false, logResultMap: false, eventQueueCapacity: 1000 }, log: () => {},
    });
    const result = await runtime.runSingleTask(ASSISTANT_SKILL, { message: "有哪些 skill?", mentionedSkills: [] }, []);
    expect(result).toMatchObject({ status: "succeeded", output: { reply: "共有 19 个 skill。" } });
    expect(llm.toolsOfferedTo(ASSISTANT_SKILL)).toEqual([...SKILL_TOOL_NAMES, "submit_result"]);
  });

  it("keeps the tool of the old extraction flow out of every prompt", async () => {
    const set = await load();
    for (const skill of [...set.steps.values(), ...set.knowledge.values()]) {
      expect(skill.kind === "knowledge" ? await skill.readPrompt() : skill.prompt, skill.name).not.toMatch(/submit_highlights|Skill tool|`Skill`/);
    }
  });
});
