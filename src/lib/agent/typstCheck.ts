import { sanitizeGeneratedTypst } from "./typstOutput";

/** The Typst compile functions, injected by the caller (the real ones live in typstServerCompile.ts). */
export type TypstEngine = {
  compileToSvg(source: string): Promise<{ svg: string; pageCount: number }>;
  measureAutoHeight(source: string): Promise<number | null>;
  countBodyChars(source: string): number;
};

/**
 * Facts about a compiled document. No judgement on whether the page count is acceptable.
 * `sanitizedSource` is present only when the automatic fixes changed the submitted source.
 */
export type DocumentCheck = {
  ok: boolean; errors: string[]; pageCount: number | null; fillRatio: number | null;
  charCount: number | null; sanitizedSource?: string;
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
      charCount: engine.countBodyChars(sanitizedSource), ...changed(source, sanitizedSource),
    };
  } catch (err) {
    return {
      ok: false, errors: [errorMessage(err)], pageCount: null, fillRatio: null, charCount: null,
      ...changed(source, sanitizedSource),
    };
  }
}

/** The fixed source, only when it differs from what was submitted. */
function changed(source: string, sanitizedSource: string): { sanitizedSource?: string } {
  return sanitizedSource === source ? {} : { sanitizedSource };
}

/** The source the check compiled: the fixed one when the fixes changed it, otherwise the submitted one. */
export function compiledSource(source: string, check: DocumentCheck): string {
  return check.sanitizedSource ?? source;
}
