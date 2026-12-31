import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defineTool, type ToolContext } from "@/lib/framework";
import { fitInitialResume } from "../resumeLayout";
import { checkDocument, compiledSource, type TypstEngine } from "../typstCheck";
import { TAG_NETWORK, TAG_PERSONAL_DATA } from "./policy";
import { applyResumePatch } from "./resumePatch";

const currentResume = z.looseObject({ currentTypstSource: z.string().min(1) });

const draftInput = z.strictObject({
  patch: z.string().min(1).optional().describe(
    "Codex-style patch wrapped in *** Begin Patch and *** End Patch. " +
    "Use *** Add File: resume.typ followed by + lines for a new resume. " +
    "For revisions, use *** Update File: resume.typ and hunks starting with @@ or @@ plus an exact anchor line. " +
    "Prefix unchanged, removed and added lines with a space, - and + respectively. Include enough context for a unique match.",
  ),
  draftId: z.string().min(1).optional().describe("Base draft returned by an earlier call. Omit on the first call."),
});

export function createResumeDrafts(engine: TypstEngine) {
  const started = new Set<string>();
  const drafts = new Map<string, { runId: string; taskIndex: number; authoredSource: string; source: string }>();

  function getDraft(id: string, ctx: ToolContext) {
    const draft = drafts.get(id);
    if (!draft || draft.runId !== ctx.runId || draft.taskIndex !== ctx.taskIndex) {
      throw new Error("Use a draftId returned by compile_resume_draft in this task.");
    }
    return draft;
  }

  const tool = defineTool({
    name: "compile_resume_draft",
    description: "Apply a line-number-free context patch and compile the resume in memory. " +
      "For the first refinement, patch the current resume, or omit patch to compile it as-is. " +
      "For subsequent revisions send draftId and patch. Returns draftId, pageCount, fillRatio and errors without the source. " +
      "Also returns remainingLines and remainingChars, the estimated extra body lines and characters they can hold " +
      "on the first page, or null when unknown. " +
      "remainingPt estimates usable first-page space. layout reports last-page space to the physical bottom (including margin), " +
      "page break locations and likely causes, and possible text/text or text/rule overlaps. Unknown means insufficient evidence. " +
      "Initial generation can try small layout adjustments locally and reports layoutFittingTried when it does. " +
      "Patch the text you authored; compiler fixes are applied separately.",
    inputSchema: draftInput,
    access: "read",
    tags: [TAG_NETWORK, TAG_PERSONAL_DATA],
    async execute({ patch, draftId }, ctx) {
      const task = JSON.stringify([ctx.runId, ctx.taskIndex]);
      const current = currentResume.safeParse(ctx.input);
      let nextSource: string;
      if (draftId !== undefined) {
        if (patch === undefined) throw new Error("Supply a context patch for the selected draft.");
        nextSource = applyResumePatch(getDraft(draftId, ctx).authoredSource, patch);
      } else {
        if (started.has(task)) throw new Error("This task already has a draft. Supply its draftId with a context patch.");
        if (!current.success && patch === undefined) throw new Error("Supply an *** Add File: resume.typ patch for the first draft.");
        const base = current.success ? current.data.currentTypstSource : "";
        nextSource = patch === undefined ? base : applyResumePatch(base, patch);
        started.add(task);
      }
      const { source, check, layoutFittingTried } = current.success
        ? { source: nextSource, check: await checkDocument(nextSource, engine), layoutFittingTried: false }
        : await fitInitialResume(nextSource, engine);
      const id = randomUUID();
      const { sanitizedSource, ...metrics } = check;
      drafts.set(id, {
        runId: ctx.runId, taskIndex: ctx.taskIndex, authoredSource: nextSource, source: compiledSource(source, check),
      });
      return {
        ...metrics, draftId: id,
        ...(layoutFittingTried ? { layoutFittingTried } : {}),
        ...(source === nextSource && sanitizedSource === undefined ? {} : { sourceAdjusted: true }),
      };
    },
  });

  return {
    tool,
    resolveSubmission(skill: { name: string }, output: unknown, ctx: ToolContext): unknown {
      if (!["generate-resume", "refine-resume"].includes(skill.name) || !output || typeof output !== "object" || !("draftId" in output) ||
          typeof output.draftId !== "string") return output;
      const { draftId, ...fields } = output;
      const draft = getDraft(draftId, ctx);
      return { ...fields, typstSource: draft.source };
    },
  };
}
