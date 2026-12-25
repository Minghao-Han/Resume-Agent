import { sanitizeGeneratedTypst } from "./typstOutput";

/** The Typst compile functions, injected by the caller (the real ones live in typstServerCompile.ts). */
export type TypstEngine = {
  compileToSvg(source: string): Promise<{ svg: string; pageCount: number }>;
  measureAutoHeight(source: string): Promise<number | null>;
  countBodyChars(source: string): number;
};

/** Facts about a compiled document. No judgement on whether the page count is acceptable. */
export type DocumentCheck = {
  ok: boolean; errors: string[]; pageCount: number | null; fillRatio: number | null;
  charCount: number | null; sanitizedSource: string;
};

const PAGE_HEIGHT = /data-page-height="([\d.]+)"/;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Applies the automatic fixes, compiles, and reports the facts. Never rejects. */
export async function checkDocument(source: string, engine: TypstEngine): Promise<DocumentCheck> {
  let sanitizedSource = source;
  try {
    sanitizedSource = sanitizeGeneratedTypst(source);
    const { svg, pageCount } = await engine.compileToSvg(sanitizedSource);
    const match = svg.match(PAGE_HEIGHT);
    const pageHeight = match ? parseFloat(match[1]) : 0;
    const autoHeight = await engine.measureAutoHeight(sanitizedSource);
    const fillRatio =
      pageHeight > 0 && autoHeight !== null ? Math.round((autoHeight / pageHeight) * 100) / 100 : null;
    return {
      ok: true, errors: [], pageCount, fillRatio,
      charCount: engine.countBodyChars(sanitizedSource), sanitizedSource,
    };
  } catch (err) {
    return { ok: false, errors: [errorMessage(err)], pageCount: null, fillRatio: null, charCount: null, sanitizedSource };
  }
}
