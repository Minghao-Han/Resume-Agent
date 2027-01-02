import { TaskFailure, ToolRegistry, type ToolContext } from "@/lib/framework";
import type { TypstEngine } from "../typstCheck";
import { createCompileDocumentTool } from "./compileDocument";
import { createDataTools } from "./dataTools";
import { createFetchUrlTool, type FetchUrlResult } from "./fetchUrl";
import { createResumeDrafts } from "./resumeDrafts";
import { resumeIdsByInput } from "./resumeIds";
import type { ResumeData } from "./resumeData";

export type ResumeToolDeps = {
  data: ResumeData; engine: TypstEngine; fetch: typeof fetch; lookup: (hostname: string) => Promise<string[]>;
};

function linkedInGuestUrl(submitted: string): string | undefined {
  if (!URL.canParse(submitted)) return;
  const url = new URL(submitted);
  if (!["https:", "http:"].includes(url.protocol) || !/^(?:[a-z0-9-]+\.)*linkedin\.com$/.test(url.hostname)) return;
  const id = /^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/.exec(url.pathname)?.[1];
  if (id) return `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`;
}

/** The one registry holding every tool of every resume workflow. */
export function buildResumeTools(deps: ResumeToolDeps) {
  const registry = new ToolRegistry();
  for (const tool of createDataTools(deps.data)) registry.register(tool);
  const reader = createFetchUrlTool(deps);
  const reads = new WeakMap<ToolContext, Map<string, FetchUrlResult>>();
  registry.register({
    ...reader,
    async execute(args: { url: string }, ctx: ToolContext) {
      if (ctx.skillName !== "analyze-jd") return reader.execute(args, ctx);
      const input = ctx.input as { jdText: string; jdIsUrl: boolean };
      const submitted = input.jdText.trim();
      const requested = args.url.trim();
      const guest = linkedInGuestUrl(submitted);
      // The model may omit tracking parameters or a trailing slash when quoting the posting.
      // Always fetch the user-supplied URL for this case.
      const target = guest && guest === linkedInGuestUrl(requested) ? submitted : requested;
      if (!input.jdIsUrl || (target !== submitted && target !== guest)) {
        return { error: "Read only the job link supplied in the input." };
      }
      const attempts = reads.get(ctx) ?? new Map<string, FetchUrlResult>();
      const cached = attempts.get(target);
      if (cached) return cached;
      const result = await reader.execute({ url: target }, ctx);
      attempts.set(target, result);
      reads.set(ctx, attempts);
      return result;
    },
  });
  registry.register(createCompileDocumentTool(deps.engine));
  const drafts = createResumeDrafts(deps.engine);
  registry.register(drafts.tool);
  function resolveSubmission(skill: { name: string }, output: unknown, ctx: ToolContext) {
    if (skill.name === "select-highlights" && ctx.input && typeof ctx.input === "object") {
      const aliases = resumeIdsByInput.get(ctx.input);
      if (aliases) {
        for (const { highlightId } of (output as { selections: Array<{ highlightId: string }> }).selections) {
          aliases.storedHighlightId(highlightId);
        }
      }
      return output;
    }
    if (skill.name !== "analyze-jd") return drafts.resolveSubmission(skill, output, ctx);
    const input = ctx.input as { jdText?: string; jdIsUrl?: boolean };
    if (input.jdIsUrl) {
      const read = Array.from(reads.get(ctx)?.values() ?? []).at(-1);
      if (!read) throw new Error("Read the submitted job link with fetch_url before submitting.");
      if ("error" in read) {
        if (read.status === 429) throw new TaskFailure("JD_FETCH_RATE_LIMITED");
        throw new TaskFailure("JD_FETCH_FAILED", { detail: read.error });
      }
    }
    if (!(output as { role: string }).role.trim()) {
      if (input.jdIsUrl) throw new TaskFailure("JD_URL_UNREADABLE");
      throw new TaskFailure(input.jdText?.trim() ? "JD_NOT_RECOGNIZED" : "JD_TEXT_MISSING");
    }
    return output;
  }
  return Object.assign(registry, { resolveSubmission, resumeDrafts: drafts });
}
