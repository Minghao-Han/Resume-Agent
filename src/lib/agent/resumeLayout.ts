import { checkDocument, type TypstEngine } from "./typstCheck";
import { computeCodeMask } from "./typstOutput";
import { findBodyStartIndex } from "./typstServerCompile";

const TARGET_FILL = 0.97;

/** Try small changes to literal paragraph spacing already exposed by the template. */
export async function fitInitialResume(source: string, engine: TypstEngine) {
  let best = { source, check: await checkDocument(source, engine) };
  const { ok, pageCount, fillRatio } = best.check;
  if (!ok || pageCount === null || fillRatio === null ||
      (pageCount === 1 && (fillRatio >= TARGET_FILL || fillRatio < 0.92))) {
    return { ...best, layoutFittingTried: false };
  }

  const preamble = source.slice(0, findBodyStartIndex(source));
  const mask = computeCodeMask(preamble);
  const paragraphRule = [...preamble.matchAll(/^#set par\([^\n()]*\)/gm)].findLast((match) => mask[match.index]);
  if (!paragraphRule) return { ...best, layoutFittingTried: false };

  const rule = paragraphRule[0];
  const direction = pageCount > 1 ? -1 : 1;
  let layoutFittingTried = false;
  for (const step of [0.04, 0.08, 0.12]) {
    const adjustedRule = rule.replace(/\b(leading|spacing):\s*(\d*\.?\d+)em(?=\s*[,\)])/g,
      (original, property: string, value: string) => {
        const current = Number(value);
        const adjusted = current + direction * step;
        const floor = property === "leading" ? 0.4 : 0.45;
        if (adjusted < floor || adjusted > 1) return original;
        return `${property}: ${adjusted.toFixed(2)}em`;
      });
    if (adjustedRule === rule) continue;

    layoutFittingTried = true;
    const index = paragraphRule.index;
    const candidate = source.slice(0, index) + adjustedRule + source.slice(index + rule.length);
    const check = await checkDocument(candidate, engine);
    if (!check.ok || check.pageCount !== 1 || check.fillRatio === null || check.fillRatio > 1) continue;
    if (best.check.pageCount !== 1 || check.fillRatio > (best.check.fillRatio ?? 0)) {
      best = { source: candidate, check };
    }
    if (check.fillRatio >= TARGET_FILL || direction < 0) break;
  }
  return { ...best, layoutFittingTried };
}
