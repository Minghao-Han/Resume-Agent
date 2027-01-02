import { describe, expect, it } from "vitest";
import { applyResumePatch, editResumeSource } from "./resumePatch";

const patch = (body: string, operation = "*** Update File: resume.typ") =>
  ["*** Begin Patch", operation, body, "*** End Patch"].join("\n");

describe("applyResumePatch", () => {
  it("creates the first draft from + lines, preserving a blank line and a literal +", () => {
    expect(applyResumePatch("", patch("+= Resume\n+\n++ First bullet", "*** Add File: resume.typ")))
      .toBe("= Resume\n\n+ First bullet\n");
  });

  it("replaces an exact block under Projects using positional context", () => {
    const source = "== Experience\n#set text(size: 11pt)\n== Projects\n#set text(size: 11pt)\n";
    const result = applyResumePatch(source, patch("@@\n == Projects\n-#set text(size: 11pt)\n+#set text(size: 11.5pt)"));
    expect(result).toBe("== Experience\n#set text(size: 11pt)\n== Projects\n#set text(size: 11.5pt)\n");
  });

  it("rejects ambiguous matches and accepts a unique exact anchor above the edit", () => {
    const source = "== Experience\nOld\n== Projects\n\nOld";
    expect(() => applyResumePatch(source, patch("@@\n-Old\n+New"))).toThrow("matches multiple locations");
    expect(applyResumePatch(source, patch("@@ == Projects\n-Old\n+New"))).toBe("== Experience\nOld\n== Projects\n\nNew");
    expect(() => applyResumePatch("== Projects\nOld\n== Projects\nOld", patch("@@ == Projects\n-Old\n+New")))
      .toThrow("anchor matches multiple lines");
    expect(() => applyResumePatch(source, patch("@@ Projects\n-Old\n+New"))).toThrow("anchor does not match");
  });

  it("applies multiple hunks and preserves CRLF and a missing final newline", () => {
    const source = "Name\r\nEducation\r\nExperience\r\nProjects";
    const diff = patch("@@\n-Name\n+New Name\n+\n@@\n-Projects\n+Skills").replaceAll("\n", "\r\n");
    expect(applyResumePatch(source, diff)).toBe("New Name\r\n\r\nEducation\r\nExperience\r\nSkills");
  });

  it("requires a location for insertions and supports blank, indented context", () => {
    const source = "Header\n\n  text\n";
    expect(() => applyResumePatch(source, patch("@@\n+Added"))).toThrow("include unchanged context");
    expect(applyResumePatch(source, patch("@@\n \n   text\n+Added"))).toBe("Header\n\n  text\nAdded\n");
    expect(applyResumePatch(source, patch("@@ Header\n+Added"))).toBe("Header\nAdded\n\n  text\n");
  });

  it("matches against the base source and rejects overlapping hunks", () => {
    expect(() => applyResumePatch("a\nb", patch("@@\n-a\n+x\n@@\n-x\n+y"))).toThrow("does not match");
    expect(() => applyResumePatch("a\nb", patch("@@\n-a\n+x\n b\n@@\n-b\n+y"))).toThrow("overlapping context");
  });

  it("rejects invalid operations, paths, patch lines, no-op changes and deleting the resume", () => {
    expect(() => applyResumePatch("a\n", patch("@@\n-a\n+b", "*** Update File: other.typ"))).toThrow("patch target");
    expect(() => applyResumePatch("a\n", patch("@@\n-a\n+b\n*** Update File: resume.typ\n@@\n-b\n+c")))
      .toThrow("Prefix each hunk line");
    expect(() => applyResumePatch("", patch("= Resume", "*** Add File: resume.typ"))).toThrow("only + lines");
    expect(() => applyResumePatch("a\n", "@@ -1 +1 @@\n-a\n+b")).toThrow("Wrap the patch");
    expect(() => applyResumePatch("a\n", patch("@@\n-a\n+a"))).toThrow("does not change");
    expect(() => applyResumePatch("a\n", patch("@@\n-a"))).toThrow("must contain source");
  });
});

describe("literal edits", () => {
  const edit = (source: string, old_string: string, new_string: string, replace_all = false) =>
    editResumeSource(source, { file_path: "resume.typ", old_string, new_string, replace_all });

  it("matches exact whitespace and inserts replacement text literally", () => {
    expect(edit("  a\r\n  b\r\n", "  a\r\n  b", "$& $1")).toBe("$& $1\r\n");
    expect(() => edit(" a\n", "  a", "b")).toThrow("does not match");
  });

  it("reports ambiguous matches and allows deleting all matches", () => {
    expect(() => edit("- bullet\n- bullet\n", "- bullet\n", "")).toThrow("matches 2 locations");
    expect(edit("- bullet\n- bullet\n", "- bullet\n", "", true)).toBe("");
    expect(() => edit("abc", "z", "", true)).toThrow("does not match");
  });

  it("rejects empty matches, no-op edits and other paths", () => {
    expect(() => edit("abc", "", "z")).toThrow("exact source text");
    expect(() => edit("abc", "a", "a")).toThrow("does not change");
    expect(() => editResumeSource("abc", { file_path: "other.typ", old_string: "a", new_string: "x" })).toThrow("resume.typ");
  });
});
