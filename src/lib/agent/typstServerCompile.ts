import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { BodyTypography } from "./typstCheck";
import { computeCodeMask } from "./typstOutput";

// Server-side (Node) counterpart to src/lib/typstClient.ts — that module is
// browser-only ("use client") and fetches its wasm over HTTP from public/typst/.
// Here we read the same wasm binaries straight off disk, and resolve
// `@preview/...` package imports via a synchronous fetch (the compiler's
// PackageRegistry.resolve callback is called synchronously from inside the
// WASM module, so native fetch — which is always async — can't be used
// directly; shelling out to curl is the pragmatic way to get a blocking HTTP
// GET without a new dependency, and was already validated working earlier in
// this project's development for the same @preview resolution need).
type TypstSnippetModule = typeof import("@myriaddreamin/typst.ts/contrib/snippet");
type TypstMainModule = typeof import("@myriaddreamin/typst.ts");

let readyPromise: Promise<TypstSnippetModule> | null = null;

function fetchPackageSync(url: string): Uint8Array | undefined {
  try {
    const out = execFileSync("curl", ["-sL", url], { maxBuffer: 1024 * 1024 * 50 });
    return new Uint8Array(out);
  } catch {
    return undefined;
  }
}

function getTypst() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const [snippetMod, mainMod]: [TypstSnippetModule, TypstMainModule] = await Promise.all([
        import("@myriaddreamin/typst.ts/contrib/snippet"),
        import("@myriaddreamin/typst.ts"),
      ]);
      const { $typst, TypstSnippet } = snippetMod;
      const { MemoryAccessModel } = mainMod;

      // bin/resume-agent.js pins the server's cwd to the package root, so node_modules is found from it.
      const wasmDir = path.resolve(process.cwd(), "node_modules/@myriaddreamin");
      const [compilerWasm, rendererWasm] = await Promise.all([
        readFile(path.join(wasmDir, "typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm")),
        readFile(path.join(wasmDir, "typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm")),
      ]);

      $typst.setCompilerInitOptions({ getModule: () => compilerWasm });
      $typst.setRendererInitOptions({ getModule: () => rendererWasm });

      const accessModel = new MemoryAccessModel();
      $typst.use(
        TypstSnippet.withAccessModel(accessModel),
        TypstSnippet.fetchPackageBy(accessModel, (_spec, url) => fetchPackageSync(url))
      );

      return snippetMod;
    })();
  }
  return readyPromise;
}

export type ServerCompileResult = { svg: string; pageCount: number };

export async function compileToSvg(source: string): Promise<ServerCompileResult> {
  const { $typst } = await getTypst();
  const svg = await $typst.svg({ mainContent: source });
  const pageCount = (svg.match(/class="typst-page"/g) || []).length || 1;
  return { svg, pageCount };
}

const DECLARATION_KEYWORDS = ["#import", "#let", "#set", "#show"];

/**
 * Finds the character index where a template's declarations (imports, `#let`
 * bindings, `#set`/`#show` rules — including multi-line ones like
 * `#show: resume.with(...)`) end and its real body content begins.
 *
 * Deliberately not tied to any specific heading convention (e.g. `==`) —
 * it only recognizes declaration keywords, so it works both on templates
 * built around a `@preview` package and on plain hand-written templates with
 * no package import at all. Shared by insertAutoHeightOverride (splice
 * point) and countBodyChars (where to start counting).
 */
export function findBodyStartIndex(source: string): number {
  const mask = computeCodeMask(source);
  const lines = source.split("\n");
  let idx = 0;
  let depth = 0;
  let lastDeclLine = -1;
  let lastDeclEndIdx = 0;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineStart = idx;
    const lineEnd = idx + line.length;
    const startDepth = depth;

    for (let i = lineStart; i < lineEnd; i++) {
      if (!mask[i]) continue;
      const ch = source[i];
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
    }

    const trimmed = line.trim();
    const isBlankOrComment = trimmed === "" || trimmed.startsWith("//");
    let startsWithDecl = false;
    if (startDepth === 0 && !isBlankOrComment) {
      for (let i = lineStart; i < lineEnd; i++) {
        if (!mask[i]) continue;
        const rest = source.slice(i, lineEnd);
        startsWithDecl = DECLARATION_KEYWORDS.some((kw) => rest.startsWith(kw));
        break;
      }
    }

    const stillDeclaration = startDepth > 0 || isBlankOrComment || startsWithDecl;
    if (stillDeclaration) {
      lastDeclLine = li;
      lastDeclEndIdx = lineEnd + 1;
    } else if (startDepth === 0) {
      break;
    }

    idx = lineEnd + 1;
  }

  return lastDeclLine === -1 ? 0 : Math.min(lastDeclEndIdx, source.length);
}

/**
 * Splices `#set page(height: auto)` right after a template's declarations
 * boundary (see findBodyStartIndex) — Typst `set` rules merge per-field and
 * a later one for the same field wins, so this takes precedence over
 * whatever page height an imported `@preview` package's own setup applied.
 *
 * Note: because Typst applies a page-property change starting from the next
 * page, this override causes an (expected, harmless) page break right at the
 * splice point — see measureAutoHeight, which reads the LAST page's height,
 * not the first.
 */
export function insertAutoHeightOverride(source: string): string {
  const idx = findBodyStartIndex(source);
  return source.slice(0, idx) + "#set page(height: auto)\n" + source.slice(idx);
}

/**
 * Counts characters in a template's body content only (everything after the
 * declarations boundary — see findBodyStartIndex), as a simple, robust
 * proxy for "how much content is here" that doesn't need to semantically
 * parse bullets/entries.
 */
export function countBodyChars(source: string): number {
  return source.length - findBodyStartIndex(source);
}

/**
 * Compiles `source` with the page height forced to auto-fit its content, and
 * returns the resulting content height in pt (the LAST page's height — see
 * insertAutoHeightOverride's note on the page break this causes). Returns
 * null if compilation fails.
 */
export async function measureAutoHeight(source: string): Promise<number | null> {
  try {
    const { svg } = await compileToSvg(insertAutoHeightOverride(source));
    const heights = [...svg.matchAll(/data-page-height="([\d.]+)"/g)].map((m) => parseFloat(m[1]));
    if (heights.length === 0) return null;
    return heights[heights.length - 1];
  } catch {
    return null;
  }
}

const typographyProbe = z.object({ width: z.number().positive(), pitch: z.number().positive(), sampleWidth: z.number().positive() });
const textEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Use rendered text for the width sample so its character mix can follow the document's language. */
export async function measureBodyTypography(source: string, svg: string): Promise<BodyTypography | null> {
  const textRuns = [...svg.matchAll(/<h5:div class="tsel"[^>]*>([^<]*)<\/h5:div>/g)];
  const renderedText = textRuns.map((run) => run[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => textEntities[entity])).join(" ");
  const sample = [...(renderedText.replace(/\s+/g, " ").trim() || "Sample resume body text")].slice(0, 320);
  const label = `resume-agent-typography-${randomUUID()}`;
  const mainFilePath = `/tmp/${label}.typ`;
  const { $typst } = await getTypst();
  const compiler = await $typst.getCompiler();
  // Probe a separate in-memory document. The submitted resume source and SVG never contain the probe.
  compiler.addSource(mainFilePath, source + `

#layout(size => context {
  let sample = text(${JSON.stringify(sample.join(""))})
  let line = text(${JSON.stringify(sample.slice(0, 12).join(""))})
  let pitch = measure(line + linebreak() + line).height - measure(line).height
  [#metadata((width: size.width.pt(), pitch: pitch.pt(), sampleWidth: measure(sample).width.pt())) <${label}>]
})
`);
  try {
    return await compiler.runWithWorld({ mainFilePath }, async (world) => {
      const result = await world.compile({ diagnostics: "full" });
      if (result.hasError) return null;
      const queried = await world.query<unknown>({ selector: `<${label}>`, field: "value" });
      const values: unknown = typeof queried === "string" ? JSON.parse(queried) : queried;
      const measured = typographyProbe.safeParse(Array.isArray(values) ? values[0] : undefined);
      if (!measured.success) return null;
      const { width, pitch, sampleWidth } = measured.data;
      return { linePitchPt: pitch, charsPerLine: Math.floor(width * sample.length / sampleWidth) };
    });
  } finally {
    compiler.unmapShadow(mainFilePath);
  }
}
