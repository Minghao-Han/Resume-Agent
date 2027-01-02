import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defineTool, type ToolContext } from "@/lib/framework";
import { fitInitialResume } from "../resumeLayout";
import { checkDocument, compiledSource, type DocumentCheck, type TypstEngine } from "../typstCheck";
import { TAG_NETWORK, TAG_PERSONAL_DATA } from "./policy";
import { editResumeSource } from "./resumePatch";
import { resumeIdsByInput } from "./resumeIds";

const currentResume = z.looseObject({ currentTypstSource: z.string().min(1) });
const highlightIdsSchema = z.array(z.string().min(1)).max(100);

const draftInput = z.strictObject({
  source: z.string().min(1).optional().describe("Full authored Typst for a new resume only."),
  draftId: z.string().min(1).optional().describe("Base draft returned by an earlier call or supplied by the writing task."),
  file_path: z.literal("resume.typ").optional(),
  old_string: z.string().min(1).optional(),
  new_string: z.string().optional(),
  replace_all: z.boolean().optional(),
  highlightIds: highlightIdsSchema.optional().describe("Complete set of saved highlight IDs used in this version, including after additions or removals."),
});

export type ResumeDraftVersion = {
  authoredSource: string;
  source: string;
  diagnostics: Omit<DocumentCheck, "sanitizedSource">;
  highlightIds?: readonly string[];
};

type StoredDraft = ResumeDraftVersion & { taskIndex: number; skillName?: string };

type DraftRun = {
  versions: Map<string, StoredDraft>;
  started: Set<number>;
  submitted: Map<number, string>;
};

export function createResumeDrafts(engine: TypstEngine) {
  const runs = new Map<string, DraftRun>();
  const fitInputs = new WeakMap<object, { runId: string; taskIndex: number; draftId: string }>();

  function fitGrant(ctx: ToolContext) {
    if (ctx.skillName !== "fit-resume" || !ctx.input || typeof ctx.input !== "object") return undefined;
    const grant = fitInputs.get(ctx.input);
    return grant?.runId === ctx.runId && grant.taskIndex === ctx.taskIndex ? grant : undefined;
  }

  function getDraft(id: string, ctx: ToolContext) {
    const draft = runs.get(ctx.runId)?.versions.get(id);
    if (!draft || (draft.taskIndex !== ctx.taskIndex && fitGrant(ctx)?.draftId !== id)) {
      throw new Error("Use a draftId returned by compile_resume_draft in this task or granted by its writing dependency.");
    }
    return draft;
  }

  function validateHighlightIds(ids: readonly string[], input: unknown) {
    if (new Set(ids).size !== ids.length) throw new Error("Each highlight ID must appear once.");
    const aliases = input && typeof input === "object" ? resumeIdsByInput.get(input) : undefined;
    for (const id of ids) aliases?.storedHighlightId(id);
  }

  function readFinal(runId: string, taskIndex: number, draftId: string): ResumeDraftVersion | undefined {
    const run = runs.get(runId);
    if (run?.submitted.get(taskIndex) !== draftId) return undefined;
    return run.versions.get(draftId);
  }

  function compareFitness(a: StoredDraft, b: StoredDraft): number {
    const left = a.diagnostics;
    const right = b.diagnostics;
    if (left.ok !== right.ok) return Number(left.ok) - Number(right.ok);
    if (!left.ok) return 0;
    return (right.pageCount ?? Infinity) - (left.pageCount ?? Infinity) ||
      Number(right.layout?.overlap.status === "suspected") - Number(left.layout?.overlap.status === "suspected") ||
      (left.pageCount !== null && left.pageCount > 1
        ? (left.layout?.lastPageBottomSpacePt ?? 0) - (right.layout?.lastPageBottomSpacePt ?? 0)
        : 0) ||
      Math.abs((right.fillRatio ?? 0) - 1) - Math.abs((left.fillRatio ?? 0) - 1);
  }

  function bestFitDraft(ctx: ToolContext) {
    const grant = fitGrant(ctx);
    const run = runs.get(ctx.runId);
    if (!grant || !run) return undefined;
    let best: { draftId: string; draft: StoredDraft } | undefined;
    for (const [draftId, draft] of run.versions) {
      if (draftId !== grant.draftId && (draft.taskIndex !== ctx.taskIndex || draft.skillName !== "fit-resume")) continue;
      if (!best || compareFitness(draft, best.draft) >= 0) best = { draftId, draft };
    }
    return best;
  }

  const tool = defineTool({
    name: "compile_resume_draft",
    description: "Compile a new resume from source, or initialize refinement from the current resume with empty arguments. " +
      "To modify a draft, send draftId, file_path (resume.typ), old_string, new_string and optionally replace_all. " +
      "In generation and fitting, supply highlightIds for the full version after the edit. " +
      "Returns draftId, pageCount, fillRatio and errors without the source. " +
      "Also returns remainingLines and remainingChars, the estimated extra body lines and characters they can hold " +
      "on the first page, or null when unknown. " +
      "remainingPt estimates usable first-page space. layout reports last-page space to the physical bottom (including margin), " +
      "page break locations and likely causes, and possible text/text or text/rule overlaps. Unknown means insufficient evidence. " +
      "Initial generation can try small layout adjustments locally and reports layoutFittingTried when it does. " +
      "Match the text you authored; compiler fixes are applied separately.",
    inputSchema: draftInput,
    access: "read",
    tags: [TAG_NETWORK, TAG_PERSONAL_DATA],
    async execute({ source: initialSource, draftId, file_path, old_string, new_string, replace_all, highlightIds }, ctx) {
      if (ctx.skillName === "fit-resume" && !fitGrant(ctx)) {
        throw new Error("This fitting task has no authorized writing draft.");
      }
      if (highlightIds) validateHighlightIds(highlightIds, ctx.input);
      const current = currentResume.safeParse(ctx.input);
      let nextSource: string;
      const hasEdit = [file_path, old_string, new_string, replace_all].some((field) => field !== undefined);
      let run = runs.get(ctx.runId);
      if (draftId !== undefined) {
        if (initialSource !== undefined || file_path === undefined || old_string === undefined || new_string === undefined) {
          throw new Error("Supply file_path, old_string and new_string for the selected draft.");
        }
        nextSource = editResumeSource(getDraft(draftId, ctx).authoredSource, { file_path, old_string, new_string, replace_all });
      } else {
        if (ctx.skillName === "fit-resume") throw new Error("Start fitting from the writing task's draftId.");
        if (run?.started.has(ctx.taskIndex)) throw new Error("This task already has a draft. Supply its draftId.");
        if (hasEdit) throw new Error("Supply a draftId to edit an existing draft.");
        if (current.success && initialSource !== undefined) throw new Error("Initialize refinement from the current resume.");
        const base = current.success ? current.data.currentTypstSource : initialSource;
        if (!base) throw new Error("Supply source for the first draft.");
        nextSource = base;
      }
      if (!run) {
        run = { versions: new Map(), started: new Set(), submitted: new Map() };
        runs.set(ctx.runId, run);
      }
      if (draftId === undefined) run.started.add(ctx.taskIndex);
      let compiled: Awaited<ReturnType<typeof fitInitialResume>>;
      try {
        compiled = current.success || ctx.skillName === "fit-resume"
          ? { source: nextSource, check: await checkDocument(nextSource, engine), layoutFittingTried: false }
          : await fitInitialResume(nextSource, engine);
      } catch (error) {
        if (draftId === undefined) run.started.delete(ctx.taskIndex);
        throw error;
      }
      if (runs.get(ctx.runId) !== run) throw new Error("The draft run has ended.");
      const { source, check, layoutFittingTried } = compiled;
      const id = randomUUID();
      const { sanitizedSource, ...metrics } = check;
      run.versions.set(id, {
        taskIndex: ctx.taskIndex, skillName: ctx.skillName, authoredSource: nextSource, source: compiledSource(source, check),
        diagnostics: metrics, ...(highlightIds === undefined ? {} : { highlightIds: [...highlightIds] }),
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
    prepareFit(runId: string, writingTaskIndex: number, draftId: string, input: object, fitTaskIndex: number): ResumeDraftVersion | undefined {
      const draft = readFinal(runId, writingTaskIndex, draftId);
      const original = runs.get(runId)?.versions.get(draftId);
      if (!draft || original?.skillName !== "generate-resume") return undefined;
      fitInputs.set(input, { runId, taskIndex: fitTaskIndex, draftId });
      return draft;
    },
    selectFitFallback(runId: string, taskIndex: number, input: unknown) {
      const best = bestFitDraft({ runId, taskIndex, input, skillName: "fit-resume" });
      if (best) runs.get(runId)?.submitted.set(taskIndex, best.draftId);
      return best;
    },
    readFinal,
    release(runId: string) {
      runs.delete(runId);
    },
    resolveSubmission(skill: { name: string }, output: unknown, ctx: ToolContext): unknown {
      if (!["generate-resume", "fit-resume", "refine-resume"].includes(skill.name) || !output || typeof output !== "object" ||
          !("draftId" in output) || typeof output.draftId !== "string") return output;
      if (skill.name === "fit-resume" && !fitGrant(ctx)) {
        throw new Error("This fitting task has no authorized writing draft.");
      }
      const draft = getDraft(output.draftId, ctx);
      if (skill.name === "fit-resume" && !draft.diagnostics.ok) {
        const best = bestFitDraft(ctx);
        if (best?.draft.diagnostics.ok) {
          throw new Error(`This draft failed to compile. A previous version compiled successfully: ${best.draftId}.`);
        }
      }
      if (skill.name === "fit-resume" && draft.diagnostics.ok && draft.diagnostics.pageCount !== 1) {
        const best = bestFitDraft(ctx);
        throw new Error(best?.draft.diagnostics.pageCount === 1
          ? `Submit the compiled one-page draft ${best.draftId} with its highlight IDs.`
          : "The compiler has not confirmed a single page. Remove the weakest evidence and compile again.");
      }
      if ("highlightIds" in output) {
        const ids = highlightIdsSchema.parse(output.highlightIds);
        validateHighlightIds(ids, ctx.input);
        const known = draft.highlightIds;
        if (known && (ids.length !== known.length || !ids.every((id) => known.includes(id)))) {
          throw new Error("Submit the highlight IDs of the selected draft version.");
        }
        draft.highlightIds ??= ids;
      }
      runs.get(ctx.runId)?.submitted.set(ctx.taskIndex, output.draftId);
      return output;
    },
  };
}
