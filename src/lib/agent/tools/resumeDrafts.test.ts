import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createResumeDrafts } from "./resumeDrafts";

const ctx = { runId: "run", taskIndex: 3, input: {}, skillName: "generate-resume" };
const skill = { name: "generate-resume" };
const add = (...lines: string[]) => lines.join("\n") + "\n";
const edit = (old_string: string, new_string: string) => ({ file_path: "resume.typ" as const, old_string, new_string });

const resultSchema = z.object({ draftId: z.string(), ok: z.boolean(), pageCount: z.number().nullable(), fillRatio: z.number().nullable() });

function setup() {
  const compileToSvg = vi.fn().mockResolvedValue({ svg: '<g data-page-height="792"></g>', pageCount: 1 });
  const drafts = createResumeDrafts({
    compileToSvg, measureAutoHeight: async () => 720, countBodyChars: (source) => source.length,
  });
  return { ...drafts, compileToSvg };
}

describe("resume draft references", () => {
  it("locally fits an initial draft and keeps patches relative to what the model authored", async () => {
    const drafts = createResumeDrafts({
      compileToSvg: async (source) => ({
        svg: '<g data-page-height="100"></g>', pageCount: source.includes("leading: 0.52em") ? 1 : 2,
      }),
      measureAutoHeight: async () => 96,
      countBodyChars: (source) => source.length,
    });
    const output = await drafts.tool.execute({ source: add("#set par(leading: 0.6em)", "= Resume") }, ctx);
    const { draftId } = resultSchema.parse(output);
    expect(output).toMatchObject({ pageCount: 1, fillRatio: 0.96, layoutFittingTried: true, sourceAdjusted: true });
    expect(drafts.resolveSubmission(skill, { draftId }, ctx)).toEqual({ draftId });
    expect(drafts.readFinal(ctx.runId, ctx.taskIndex, draftId)?.source).toBe("#set par(leading: 0.52em)\n= Resume\n");
    const edited = resultSchema.parse(await drafts.tool.execute({
      draftId, ...edit("= Resume", "= Edited"),
    }, ctx));
    drafts.resolveSubmission(skill, { draftId: edited.draftId }, ctx);
    expect(drafts.readFinal(ctx.runId, ctx.taskIndex, edited.draftId)?.source).toBe("#set par(leading: 0.52em)\n= Edited\n");
  });

  it("compiles an edit, emits metrics without source, and preserves the earlier draft for submission", async () => {
    const { tool, compileToSvg, resolveSubmission, readFinal } = setup();
    const first = resultSchema.parse(await tool.execute({ source: add("= Draft", "Original bullet") }, ctx));
    const output = await tool.execute({
      draftId: first.draftId,
      ...edit("Original bullet", "Revised bullet"),
    }, ctx);
    const revision = resultSchema.parse(output);
    expect(revision).toMatchObject({ ok: true, pageCount: 1, fillRatio: 0.91 });
    expect(JSON.stringify(output)).not.toContain("Revised bullet");
    expect(compileToSvg).toHaveBeenLastCalledWith("= Draft\nRevised bullet\n");
    expect(resolveSubmission(skill, { draftId: first.draftId, explanation: "Original fits better." }, ctx))
      .toEqual({ draftId: first.draftId, explanation: "Original fits better." });
    expect(readFinal(ctx.runId, ctx.taskIndex, first.draftId)?.source).toBe("= Draft\nOriginal bullet\n");
    expect(readFinal(ctx.runId, ctx.taskIndex, revision.draftId)).toBeUndefined();
    resolveSubmission(skill, { draftId: revision.draftId }, ctx);
    expect(readFinal(ctx.runId, ctx.taskIndex, revision.draftId)?.source).toBe("= Draft\nRevised bullet\n");
  });

  it("starts refinement from the existing source and submits the edit by ID", async () => {
    const { tool, compileToSvg, resolveSubmission, readFinal } = setup();
    const refinement = { ...ctx, skillName: "refine-resume", input: { currentTypstSource: "= Existing\nOriginal bullet" } };
    await expect(tool.execute({ source: add("= Replacement") }, refinement))
      .rejects.toThrow("Initialize refinement");
    const base = resultSchema.parse(await tool.execute({}, refinement));
    const result = await tool.execute({ draftId: base.draftId, ...edit("Original bullet", "Better bullet") }, refinement);
    const { draftId } = resultSchema.parse(result);
    expect(compileToSvg).toHaveBeenCalledTimes(2);
    expect(compileToSvg).toHaveBeenCalledWith("= Existing\nBetter bullet");
    expect(JSON.stringify(result)).not.toContain("Better bullet");
    expect(resolveSubmission({ name: "refine-resume" }, { draftId }, refinement)).toEqual({ draftId });
    expect(readFinal(ctx.runId, ctx.taskIndex, draftId)?.source).toBe("= Existing\nBetter bullet");
  });

  it("keeps the same base available after an ambiguous patch", async () => {
    const { tool, compileToSvg, resolveSubmission, readFinal } = setup();
    const refinement = { ...ctx, skillName: "refine-resume", input: { currentTypstSource: "== Experience\nBullet\n== Projects\nBullet" } };
    const base = resultSchema.parse(await tool.execute({}, refinement));
    await expect(tool.execute({ draftId: base.draftId, ...edit("Bullet", "New bullet") }, refinement))
      .rejects.toThrow("matches 2 locations");
    expect(compileToSvg).toHaveBeenCalledOnce();

    const revision = resultSchema.parse(await tool.execute({
      draftId: base.draftId, ...edit("== Projects\nBullet", "== Projects\nNew bullet"),
    }, refinement));
    resolveSubmission({ name: "refine-resume" }, { draftId: revision.draftId }, refinement);
    expect(readFinal(ctx.runId, ctx.taskIndex, revision.draftId)?.source).toBe("== Experience\nBullet\n== Projects\nNew bullet");
  });

  it("rejects starting another first draft in the same task", async () => {
    const { tool, compileToSvg } = setup();
    await tool.execute({ source: add("= First") }, ctx);
    await expect(tool.execute({ source: add("= Second") }, ctx)).rejects.toThrow("Supply its draftId");
    expect(compileToSvg).toHaveBeenCalledOnce();
  });

  it("rejects a patch against the wrong source and draft IDs from other tasks", async () => {
    const { tool, compileToSvg, resolveSubmission } = setup();
    const first = resultSchema.parse(await tool.execute({ source: add("= Draft", "Original") }, ctx));
    await expect(tool.execute({
      draftId: first.draftId, ...edit("Stale", "Change"),
    }, ctx)).rejects.toThrow("does not match the selected draft");
    expect(compileToSvg).toHaveBeenCalledOnce();
    expect(() => resolveSubmission(skill, { draftId: first.draftId }, { ...ctx, taskIndex: 4 })).toThrow("in this task");
  });
  it("grants fitting access only to the submitted writing version in the current run and task", async () => {
    const { tool, resolveSubmission, readFinal, prepareFit, release } = setup();
    const first = resultSchema.parse(await tool.execute({ source: "= First", highlightIds: ["h1"] }, ctx)).draftId;
    const unselected = resultSchema.parse(await tool.execute({
      draftId: first, ...edit("First", "Alternate"),
    }, ctx)).draftId;
    resolveSubmission(skill, { draftId: first, highlightIds: ["h1"] }, ctx);
    const fit = { ...ctx, taskIndex: 4, input: {}, skillName: "fit-resume" };
    expect(prepareFit(ctx.runId, ctx.taskIndex, unselected, fit.input, fit.taskIndex)).toBeUndefined();
    expect(prepareFit(ctx.runId, ctx.taskIndex, first, fit.input, fit.taskIndex)?.authoredSource).toBe("= First");
    const args = { draftId: first, ...edit("First", "Fit"), highlightIds: ["h2"] };
    await expect(tool.execute(args, { ...fit, runId: "other" })).rejects.toThrow("no authorized writing draft");
    await expect(tool.execute(args, { ...fit, taskIndex: 5 })).rejects.toThrow("no authorized writing draft");
    await expect(tool.execute(args, { ...fit, input: {} })).rejects.toThrow("no authorized writing draft");
    await expect(tool.execute({ ...args, draftId: unselected }, fit)).rejects.toThrow("granted by its writing dependency");
    const edited = resultSchema.parse(await tool.execute(args, fit)).draftId;
    expect(() => resolveSubmission({ name: fit.skillName }, { draftId: edited, highlightIds: ["h1"] }, fit))
      .toThrow("selected draft version");
    resolveSubmission({ name: fit.skillName }, { draftId: edited, highlightIds: ["h2"] }, fit);
    expect(readFinal(ctx.runId, fit.taskIndex, edited)).toMatchObject({ source: "= Fit", highlightIds: ["h2"] });
    resolveSubmission({ name: fit.skillName }, { draftId: first, highlightIds: ["h1"] }, fit);
    expect(readFinal(ctx.runId, fit.taskIndex, first)).toMatchObject({ source: "= First", highlightIds: ["h1"] });
    expect(readFinal(ctx.runId, fit.taskIndex, edited)).toBeUndefined();
    release(ctx.runId);
    expect(readFinal(ctx.runId, fit.taskIndex, first)).toBeUndefined();
  });

  it("retains the best successful fitting version when the model fails to submit", async () => {
    const { tool, resolveSubmission, readFinal, prepareFit, selectFitFallback, compileToSvg } = setup();
    compileToSvg.mockResolvedValueOnce({ svg: '<g data-page-height="792"></g>', pageCount: 2 });
    const first = resultSchema.parse(await tool.execute({ source: "= First", highlightIds: ["h1"] }, ctx)).draftId;
    resolveSubmission(skill, { draftId: first, highlightIds: ["h1"] }, ctx);
    const fit = { ...ctx, taskIndex: 4, input: {}, skillName: "fit-resume" };
    prepareFit(ctx.runId, ctx.taskIndex, first, fit.input, fit.taskIndex);
    expect(() => resolveSubmission({ name: fit.skillName }, { draftId: first, highlightIds: ["h1"] }, fit))
      .toThrow("single page");
    const successful = resultSchema.parse(await tool.execute({
      draftId: first, ...edit("First", "Fit"), highlightIds: ["h2"],
    }, fit)).draftId;
    compileToSvg.mockRejectedValueOnce(new Error("invalid Typst"));
    const invalid = resultSchema.parse(await tool.execute({
      draftId: successful, ...edit("Fit", "Invalid"), highlightIds: [],
    }, fit)).draftId;
    expect(() => resolveSubmission({ name: fit.skillName }, { draftId: invalid, highlightIds: [] }, fit))
      .toThrow(successful);
    expect(selectFitFallback(fit.runId, fit.taskIndex, fit.input)?.draftId).toBe(successful);
    expect(readFinal(fit.runId, fit.taskIndex, successful)).toMatchObject({ source: "= Fit", highlightIds: ["h2"] });
  });

});
