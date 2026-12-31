import { ToolRegistry } from "@/lib/framework";
import type { TypstEngine } from "../typstCheck";
import { createCompileDocumentTool } from "./compileDocument";
import { createDataTools } from "./dataTools";
import { createFetchUrlTool } from "./fetchUrl";
import { createResumeDrafts } from "./resumeDrafts";
import type { ResumeData } from "./resumeData";

export type ResumeToolDeps = {
  data: ResumeData; engine: TypstEngine; fetch: typeof fetch; lookup: (hostname: string) => Promise<string[]>;
};

/** The one registry holding every tool of every resume workflow. */
export function buildResumeTools(deps: ResumeToolDeps) {
  const registry = new ToolRegistry();
  for (const tool of createDataTools(deps.data)) registry.register(tool);
  registry.register(createFetchUrlTool({ fetch: deps.fetch, lookup: deps.lookup }));
  registry.register(createCompileDocumentTool(deps.engine));
  const drafts = createResumeDrafts(deps.engine);
  registry.register(drafts.tool);
  return Object.assign(registry, { resolveSubmission: drafts.resolveSubmission });
}
