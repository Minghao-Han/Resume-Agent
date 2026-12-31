import { describe, it, expect, vi } from "vitest";
import { checkDocument, type TypstEngine } from "./typstCheck";
import { sanitizeGeneratedTypst } from "./typstOutput";

const page = (h: number) => `<g class="typst-page" data-page-height="${h}"></g>`;
const engine = (over: Partial<TypstEngine> = {}): TypstEngine => ({
  compileToSvg: async () => ({ svg: page(792), pageCount: 1 }),
  measureAutoHeight: async () => 720,
  measureBodyTypography: async () => ({ linePitchPt: 14, charsPerLine: 68 }),
  countBodyChars: (s) => s.length,
  ...over,
});

describe("checkDocument", () => {
  it("reports page count and how full the page is", async () => {
    expect(await checkDocument("= Resume", engine())).toMatchObject({
      ok: true, errors: [], pageCount: 1, fillRatio: 0.91, charCount: 8,
      remainingLines: 5, remainingChars: 340,
    });
  });

  it("leaves out sanitizedSource when the automatic fixes change nothing", async () => {
    expect(await checkDocument("= Resume", engine())).not.toHaveProperty("sanitizedSource");
  });

  it("leaves out sanitizedSource for an unchanged source that fails to compile", async () => {
    const check = await checkDocument("#bad(", engine({ compileToSvg: async () => { throw new Error("unclosed delimiter"); } }));
    expect(check).not.toHaveProperty("sanitizedSource");
  });

  it("reports a fill ratio above one for content that overflows", async () => {
    const check = await checkDocument("x", engine({
      compileToSvg: async () => ({ svg: page(792) + page(792), pageCount: 2 }), measureAutoHeight: async () => 1188,
    }));
    expect(check).toMatchObject({ pageCount: 2, fillRatio: 1.5, remainingLines: 0, remainingChars: 0 });
  });

  it("preserves a successful compile when body typography cannot be measured", async () => {
    const measureBodyTypography = vi.fn().mockRejectedValue(new Error("unsupported layout"));
    const check = await checkDocument("= Resume", engine({ measureBodyTypography }));
    expect(check).toMatchObject({ ok: true, remainingLines: null, remainingChars: null });
  });

  it("counts only whole additional lines using the unrounded height", async () => {
    const check = await checkDocument("= Resume", engine({ measureAutoHeight: async () => 778.1 }));
    expect(check).toMatchObject({ remainingLines: 0, remainingChars: 0 });
  });

  it("returns the compiler error instead of throwing", async () => {
    const check = await checkDocument("#bad(", engine({ compileToSvg: async () => { throw new Error("unclosed delimiter"); } }));
    expect(check).toMatchObject({
      ok: false, errors: ["unclosed delimiter"], pageCount: null, fillRatio: null, remainingLines: null, remainingChars: null,
    });
  });

  it("applies the automatic fixes before compiling", async () => {
    const compileToSvg = vi.fn().mockResolvedValue({ svg: page(792), pageCount: 1 });
    await checkDocument("**bold** costs $800", engine({ compileToSvg }));
    expect(compileToSvg).toHaveBeenCalledWith(sanitizeGeneratedTypst("**bold** costs $800"));
  });

  it("returns the fixed source when the automatic fixes change it", async () => {
    const check = await checkDocument("**bold** costs $800", engine());
    expect(check.sanitizedSource).toBe(sanitizeGeneratedTypst("**bold** costs $800"));
  });

  it("fixes the affected basic-resume headings once and preserves custom heading transforms", async () => {
    const preamble = '#import "@preview/basic-resume:0.2.9": *\n#show: resume.with()\n';
    const body = "== Work Experience\nExample role\n== Skills\nExample skill";
    const source = preamble + "#show heading.where(level: 2): set block(below: 0.45em)\n" + body;
    const check = await checkDocument(source, engine());
    const fixed = check.sanitizedSource!;
    expect(fixed).toContain("#v(0pt)\n  #line(length: 100%, stroke: 1pt)");
    expect(fixed).toContain("set block(below: 0.45em)");
    expect(fixed.endsWith(body)).toBe(true);
    expect(sanitizeGeneratedTypst(fixed)).toBe(fixed);

    const custom = preamble + "#show heading.where(level: 2): it => strong(it.body)\n" + body;
    expect(sanitizeGeneratedTypst(custom)).toBe(custom);
    const differentVersion = source.replace("0.2.9", "0.3.0");
    expect(sanitizeGeneratedTypst(differentVersion)).toBe(differentVersion);
  });
});
