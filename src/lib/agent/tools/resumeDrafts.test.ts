import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createResumeDrafts } from "./resumeDrafts";

const ctx = { runId: "run", taskIndex: 3, input: {} };
const skill = { name: "generate-resume" };
const add = (...lines: string[]) =>
  ["*** Begin Patch", "*** Add File: resume.typ", ...lines.map((line) => "+" + line), "*** End Patch"].join("\n");
const update = (hunk: string) =>
  ["*** Begin Patch", "*** Update File: resume.typ", hunk, "*** End Patch"].join("\n");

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
    const output = await drafts.tool.execute({ patch: add("#set par(leading: 0.6em)", "= Resume") }, ctx);
    const { draftId } = resultSchema.parse(output);
    expect(output).toMatchObject({ pageCount: 1, fillRatio: 0.96, layoutFittingTried: true, sourceAdjusted: true });
    expect(drafts.resolveSubmission(skill, { draftId }, ctx))
      .toEqual({ typstSource: "#set par(leading: 0.52em)\n= Resume\n" });
    const edit = resultSchema.parse(await drafts.tool.execute({
      draftId, patch: update("@@\n #set par(leading: 0.6em)\n-= Resume\n+= Edited"),
    }, ctx));
    expect(drafts.resolveSubmission(skill, { draftId: edit.draftId }, ctx))
      .toEqual({ typstSource: "#set par(leading: 0.52em)\n= Edited\n" });
  });

  it("compiles an edit, emits metrics without source, and preserves the earlier draft for submission", async () => {
    const { tool, compileToSvg, resolveSubmission } = setup();
    const first = resultSchema.parse(await tool.execute({ patch: add("= Draft", "Original bullet") }, ctx));
    const output = await tool.execute({
      draftId: first.draftId,
      patch: update("@@\n = Draft\n-Original bullet\n+Revised bullet"),
    }, ctx);
    const revision = resultSchema.parse(output);
    expect(revision).toMatchObject({ ok: true, pageCount: 1, fillRatio: 0.91 });
    expect(JSON.stringify(output)).not.toContain("Revised bullet");
    expect(compileToSvg).toHaveBeenLastCalledWith("= Draft\nRevised bullet\n");
    expect(resolveSubmission(skill, { draftId: first.draftId, explanation: "Original fits better." }, ctx))
      .toEqual({ typstSource: "= Draft\nOriginal bullet\n", explanation: "Original fits better." });
    expect(resolveSubmission(skill, { draftId: revision.draftId }, ctx)).toEqual({ typstSource: "= Draft\nRevised bullet\n" });
  });

  it("starts refinement from the existing source and submits the edit by ID", async () => {
    const { tool, compileToSvg, resolveSubmission } = setup();
    const refinement = { ...ctx, input: { currentTypstSource: "= Existing\nOriginal bullet" } };
    await expect(tool.execute({ patch: add("= Replacement") }, refinement))
      .rejects.toThrow("first draft");
    const result = await tool.execute({ patch: update("@@ = Existing\n-Original bullet\n+Better bullet") }, refinement);
    const { draftId } = resultSchema.parse(result);
    expect(compileToSvg).toHaveBeenCalledOnce();
    expect(compileToSvg).toHaveBeenCalledWith("= Existing\nBetter bullet");
    expect(JSON.stringify(result)).not.toContain("Better bullet");
    expect(resolveSubmission({ name: "refine-resume" }, { draftId }, refinement))
      .toEqual({ typstSource: "= Existing\nBetter bullet" });
  });

  it("keeps the same base available after an ambiguous patch", async () => {
    const { tool, compileToSvg, resolveSubmission } = setup();
    const refinement = { ...ctx, input: { currentTypstSource: "== Experience\nBullet\n== Projects\nBullet" } };
    const base = resultSchema.parse(await tool.execute({}, refinement));
    await expect(tool.execute({ draftId: base.draftId, patch: update("@@\n-Bullet\n+New bullet") }, refinement))
      .rejects.toThrow("Add more exact unchanged context");
    expect(compileToSvg).toHaveBeenCalledOnce();

    const revision = resultSchema.parse(await tool.execute({
      draftId: base.draftId, patch: update("@@\n == Projects\n-Bullet\n+New bullet"),
    }, refinement));
    expect(resolveSubmission({ name: "refine-resume" }, { draftId: revision.draftId }, refinement))
      .toEqual({ typstSource: "== Experience\nBullet\n== Projects\nNew bullet" });
  });

  it("rejects starting another first draft in the same task", async () => {
    const { tool, compileToSvg } = setup();
    await tool.execute({ patch: add("= First") }, ctx);
    await expect(tool.execute({ patch: add("= Second") }, ctx)).rejects.toThrow("Supply its draftId");
    expect(compileToSvg).toHaveBeenCalledOnce();
  });

  it("rejects a patch against the wrong source and draft IDs from other tasks", async () => {
    const { tool, compileToSvg, resolveSubmission } = setup();
    const first = resultSchema.parse(await tool.execute({ patch: add("= Draft", "Original") }, ctx));
    await expect(tool.execute({
      draftId: first.draftId, patch: update("@@\n = Draft\n-Stale\n+Change"),
    }, ctx)).rejects.toThrow("does not match the selected draft");
    expect(compileToSvg).toHaveBeenCalledOnce();
    expect(() => resolveSubmission(skill, { draftId: first.draftId }, { ...ctx, taskIndex: 4 })).toThrow("in this task");
  });
});
