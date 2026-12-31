// Read the axis-aligned coordinates emitted by typst.ts. Text selection boxes
// approximate glyph bounds, so reported collisions are candidates for inspection.
type Box = { x: number; y: number; right: number; bottom: number; text: string };
type Frame = { x: number; y: number; sx: number; sy: number };
type Rule = { left: number; right: number; y: number; halfStroke: number };

function attr(tag: string, name: string) {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
}

function transformed(parent: Frame, tag: string): Frame | undefined {
  const raw = attr(tag, "transform");
  if (!raw) return parent;
  const match = /^(translate|scale)\(([-\d.e+]+)(?:[,\s]+([-\d.e+]+))?\)$/.exec(raw);
  if (!match) return;
  const a = Number(match[2]);
  const b = Number(match[3] ?? (match[1] === "scale" ? a : 0));
  return match[1] === "scale" ? { ...parent, sx: parent.sx * a, sy: parent.sy * b }
    : { ...parent, x: parent.x + parent.sx * a, y: parent.y + parent.sy * b };
}

function readPage(svg: string) {
  const stack: (Frame | undefined)[] = [{ x: 0, y: 0, sx: 1, sy: 1 }];
  const boxes: Box[] = [];
  const rules: Rule[] = [];
  let incomplete = false;
  for (const [tag] of svg.matchAll(/<g\b[^>]*>|<\/g>|<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>|<path\b[^>]*>|<image\b[^>]*>/g)) {
    const frame = stack.at(-1);
    if (tag === "</g>") {
      if (stack.length === 1) break;
      stack.pop();
    } else if (tag.startsWith("<g")) {
      if (!tag.endsWith("/>")) stack.push(frame && transformed(frame, tag));
    } else if (!frame || tag.startsWith("<image") || attr(tag, "transform")) {
      incomplete = true;
    } else if (tag.startsWith("<foreignObject")) {
      const text = tag.match(/class="tsel"[^>]*>([^<]*)</)?.[1]?.replace(/&amp;/g, "&").trim();
      const x = frame.x + Number(attr(tag, "x")) * frame.sx;
      const y = frame.y + Number(attr(tag, "y")) * frame.sy;
      const x2 = x + Number(attr(tag, "width")) * frame.sx;
      const y2 = y + Number(attr(tag, "height")) * frame.sy;
      if (text && [x,y,x2,y2].every(Number.isFinite)) {
        boxes.push({ x: Math.min(x,x2), right: Math.max(x,x2), y: Math.min(y,y2), bottom: Math.max(y,y2), text });
      } else incomplete = true;
    } else {
      const line = /^M 0 0 L ([-\d.]+) 0\s*$/.exec(attr(tag, "d") ?? "");
      if (line) {
        const end = frame.x + Number(line[1]) * frame.sx;
        rules.push({ left: Math.min(frame.x,end), right: Math.max(frame.x,end), y: frame.y,
          halfStroke: Math.abs(frame.sy) * Number(attr(tag, "stroke-width") ?? 1) / 2 });
      } else incomplete = true;
    }
  }
  return { boxes, rules, incomplete };
}

export function inspectLayout(source: string, svg: string, pageHeight: number, autoHeight: number | null) {
  const pages = [...svg.matchAll(/<g\b[^>]*class="typst-page"[^>]*>/g)];
  const breaks: { page: number; startsWith: string | null; likelyCause: string }[] = [];
  const collisions: { page: number; text: string; other: string }[] = [];
  let incomplete = !pages.length;
  let lastPageBottomSpacePt: number | null = null;
  pages.forEach((page, index) => {
    const part = svg.slice(page.index + page[0].length, pages[index + 1]?.index);
    const { boxes, rules, incomplete: partial } = readPage(part);
    incomplete ||= partial || !boxes.length;
    boxes.sort((a,b) => a.y - b.y || a.x - b.x);
    if (index > 0) {
      const first = boxes[0]?.text;
      const lines = source.split(/\r?\n/);
      const matches = first ? lines.flatMap((line,i) => line.includes(first) ? [i] : []) : [];
      const explicit = matches.length === 1 && /#pagebreak\([^)]*\)\s*$/.test(lines.slice(0,matches[0]).join("\n").trimEnd());
      breaks.push({ page: index + 1, startsWith: first?.slice(0,100) ?? null,
        likelyCause: explicit ? "explicit-page-break" : autoHeight !== null && pageHeight > 0 && autoHeight > pageHeight && pages.length === 2
          ? "possible-content-overflow" : "unknown" });
    }
    for (const [i,box] of boxes.entries()) {
      if (collisions.length >= 6) break;
      const add = (other: string) => collisions.push({page: index + 1, text: box.text.slice(0,80), other});
      if (rules.some(r => r.right > box.x + 1 && r.left < box.right - 1 &&
          r.y + r.halfStroke > box.y + 1 && r.y - r.halfStroke < box.bottom - 1)) add("horizontal-rule");
      for (let j = i + 1; j < boxes.length && boxes[j].y < box.bottom - 1 && collisions.length < 6; j++) {
        const other = boxes[j];
        const height = Math.min(box.bottom,other.bottom) - other.y;
        if (height > 0.35 * Math.min(box.bottom-box.y,other.bottom-other.y) &&
            Math.min(box.right,other.right) - Math.max(box.x,other.x) > 1) add(other.text.slice(0,80));
      }
    }
    if (index === pages.length - 1 && boxes.length && !partial) {
      const height = Number(attr(page[0], "data-page-height"));
      const textBottom = boxes.reduce((max, box) => Math.max(max, box.bottom), 0);
      const bottom = rules.reduce((max, rule) => Math.max(max, rule.y + rule.halfStroke), textBottom);
      if (Number.isFinite(height)) lastPageBottomSpacePt = Math.max(0, Math.round(height - bottom));
    }
  });
  return { lastPageBottomSpacePt, breaks, overlap: { status: collisions.length ? "suspected" : incomplete ? "unknown" : "none-detected", collisions } };
}
