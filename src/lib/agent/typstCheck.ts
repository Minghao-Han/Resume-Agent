import { inspectLayout } from "./layoutDiagnostics";
import { sanitizeGeneratedTypst } from "./typstOutput";

export type BodyTypography = { linePitchPt: number; charsPerLine: number };

/** The Typst compile functions, injected by the caller (the real ones live in typstServerCompile.ts). */
export type TypstEngine = {
  compileToSvg(source: string): Promise<{ svg: string; pageCount: number }>;
  measureAutoHeight(source: string): Promise<number | null>;
  measureBodyTypography?(source: string, svg: string): Promise<BodyTypography | null>;
  countBodyChars(source: string): number;
};

/**
 * Facts about a compiled document. No judgement on whether the page count is acceptable.
 * `sanitizedSource` is present only when the automatic fixes changed the submitted source.
 */
export type DocumentCheck = {
  ok: boolean; errors: string[]; pageCount: number | null; fillRatio: number | null;
  remainingLines: number | null; remainingChars: number | null;
  remainingPt?: number | null; layout?: ReturnType<typeof inspectLayout>;
  charCount: number | null; sanitizedSource?: string;
};

const PAGE_HEIGHT = /data-page-height="([\d.]+)"/;
const UNKNOWN_CAPACITY = { remainingLines: null, remainingChars: null };

async function estimateCapacity(
  source: string, svg: string, engine: TypstEngine, pageCount: number, remainingPt: number | null,
) {
  if (pageCount > 1 || (remainingPt !== null && remainingPt <= 0)) {
    return { remainingLines: 0, remainingChars: 0 };
  }
  if (remainingPt === null) return UNKNOWN_CAPACITY;
  const typography = await engine.measureBodyTypography?.(source, svg).catch(() => null);
  if (!typography) return UNKNOWN_CAPACITY;
  const remainingLines = Math.floor(remainingPt / typography.linePitchPt);
  return { remainingLines, remainingChars: remainingLines * typography.charsPerLine };
}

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
    const hasHeight = pageHeight > 0 && autoHeight !== null;
    const fillRatio = hasHeight ? Math.round((autoHeight / pageHeight) * 100) / 100 : null;
    const capacity = await estimateCapacity(sanitizedSource, svg, engine, pageCount, hasHeight ? pageHeight - autoHeight : null);
    return {
      ok: true, errors: [], pageCount, fillRatio, ...capacity,
      remainingPt: pageCount > 1 ? 0 : hasHeight ? Math.max(0, Math.round(pageHeight - autoHeight)) : null,
      layout: inspectLayout(sanitizedSource, svg, pageHeight, autoHeight),
      charCount: engine.countBodyChars(sanitizedSource), ...changed(source, sanitizedSource),
    };
  } catch (err) {
    return {
      ok: false, errors: [errorMessage(err)], pageCount: null, fillRatio: null, charCount: null, ...UNKNOWN_CAPACITY,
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
