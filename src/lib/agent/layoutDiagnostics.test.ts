import { expect, it } from "vitest";
import { inspectLayout } from "./layoutDiagnostics";

const text = '<foreignObject x="10" y="20" width="60" height="12"><h5:div class="tsel">Projects</h5:div></foreignObject>';
const page = (content: string) => '<g class="typst-page" data-page-height="100">' + content + "</g>";

it("locates an explicit break and measures the last page separately from the first", () => {
  const layout = inspectLayout("#pagebreak()\n== Projects", page("") + page(text), 100, null);
  expect(layout.breaks).toEqual([{ page: 2, startsWith: "Projects", likelyCause: "explicit-page-break" }]);
  expect(layout.lastPageBottomSpacePt).toBe(68);
});

it("compares text and rules in page coordinates and reports unsupported transforms as unknown", () => {
  const line = '<path d="M 0 0 L 80 0 " stroke-width="1"/>';
  const check = (transform: string) => inspectLayout("", page(text + '<g transform="' + transform + '">' + line + "</g>"), 100, 80);
  expect(check("translate(0,25)").overlap.collisions).toEqual([{page: 1, text: "Projects", other: "horizontal-rule"}]);
  expect(check("translate(0,40)").overlap.status).toBe("none-detected");
  expect(check("rotate(10)").overlap.status).toBe("unknown");
  expect(inspectLayout("", page(text + text), 100, 80).overlap.status).toBe("suspected");
});
