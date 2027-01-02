const addFile = "*** Add File: resume.typ";
const updateFile = "*** Update File: resume.typ";

/** Apply a single-file context patch to the in-memory resume. The path is virtual. */
export function applyResumePatch(source: string, patch: string): string {
  const lines = patch.trim().split(/\r?\n/);
  const [begin, operation] = lines;
  if (begin !== "*** Begin Patch" || lines.at(-1) !== "*** End Patch") {
    throw new Error("Wrap the patch in *** Begin Patch and *** End Patch.");
  }
  const body = lines.slice(2, -1);
  if (operation === addFile) {
    if (source !== "") throw new Error("Use *** Add File only for the first draft of a new resume.");
    if (body.length === 0 || body.some((line) => !line.startsWith("+"))) {
      throw new Error("The first draft must contain only + lines after *** Add File: resume.typ.");
    }
    return body.map((line) => line.slice(1)).join("\n") + "\n";
  }
  if (operation !== updateFile) {
    throw new Error("Use *** Add File: resume.typ or *** Update File: resume.typ for the single patch target.");
  }
  if (source === "") throw new Error("Use *** Add File: resume.typ for the first draft of a new resume.");
  if (body.length === 0) throw new Error("Include at least one @@ hunk in the patch.");

  const sourceLines = source.split(/\r?\n/);
  const hasFinalNewline = source.endsWith("\n");
  if (hasFinalNewline) sourceLines.pop();

  // Match every hunk against the original source so added lines cannot become later context.
  const resultLines: string[] = [];
  let copiedThrough = 0;
  let index = 0;
  let hunkNumber = 0;
  while (index < body.length) {
    const header = body[index++];
    const hunk = `Hunk ${++hunkNumber}`;
    if (header !== "@@" && !header.startsWith("@@ ")) {
      throw new Error("Start each hunk with @@ or @@ followed by an exact source line.");
    }
    const anchor = header === "@@" ? undefined : header.slice(3);
    const oldLines: string[] = [];
    const newLines: string[] = [];
    let changed = false;
    while (index < body.length && body[index] !== "@@" && !body[index].startsWith("@@ ")) {
      const line = body[index++];
      const prefix = line[0];
      if (prefix !== " " && prefix !== "+" && prefix !== "-") {
        throw new Error("Prefix each hunk line with a space for context, + for additions, or - for removals.");
      }
      if (prefix !== "+") oldLines.push(line.slice(1));
      if (prefix !== "-") newLines.push(line.slice(1));
      if (prefix !== " ") changed = true;
    }
    if (!changed) throw new Error("Each @@ hunk must add or remove at least one line.");

    let start = 0;
    if (anchor !== undefined) {
      const anchorIndex = sourceLines.indexOf(anchor);
      if (anchorIndex === -1) throw new Error("The @@ anchor does not match the selected draft. Use an exact source line.");
      if (anchorIndex !== sourceLines.lastIndexOf(anchor)) {
        throw new Error("The @@ anchor matches multiple lines. Use a unique anchor or include more unchanged context in a bare @@ hunk.");
      }
      start = anchorIndex + 1;
    } else if (oldLines.length === 0) {
      throw new Error("For an additions-only hunk, include unchanged context or an exact @@ anchor.");
    }

    let match = -1;
    // An additions-only hunk inserts immediately below its anchor.
    const lastStart = oldLines.length === 0 ? start : sourceLines.length - oldLines.length;
    for (let line = start; line <= lastStart; line++) {
      if (!oldLines.every((oldLine, offset) => oldLine === sourceLines[line + offset])) continue;
      if (match !== -1) {
        throw new Error(`${hunk} matches multiple locations. Add more exact unchanged context or use a unique @@ anchor above the edit.`);
      }
      match = line;
    }
    if (match === -1) {
      throw new Error(`${hunk} does not match the selected draft. Check the base draft ID and use exact context and removed lines.`);
    }
    if (match < copiedThrough) {
      throw new Error("List @@ hunks in source order with no overlapping context. Merge overlapping hunks.");
    }
    resultLines.push(...sourceLines.slice(copiedThrough, match), ...newLines);
    copiedThrough = match + oldLines.length;
  }
  resultLines.push(...sourceLines.slice(copiedThrough));

  if (resultLines.length === 0) throw new Error("A resume draft must contain source.");
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const result = resultLines.join(newline) + (hasFinalNewline ? newline : "");
  if (result === "") throw new Error("A resume draft must contain source.");
  if (result === source) throw new Error("The patch does not change the selected draft.");
  return result;
}

export type ResumeEdit = {
  file_path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
};

export function editResumeSource(source: string, edit: ResumeEdit): string {
  const { file_path, old_string, new_string, replace_all = false } = edit;
  if (file_path !== "resume.typ") throw new Error("The only editable file is resume.typ.");
  if (old_string.length === 0) throw new Error("old_string must contain exact source text.");
  if (old_string === new_string) throw new Error("The edit does not change the selected draft.");

  const parts = source.split(old_string);
  const matches = parts.length - 1;
  if (matches === 0) throw new Error("old_string does not match the selected draft.");
  if (matches > 1 && !replace_all) {
    throw new Error(`old_string matches ${matches} locations. Include more exact surrounding text.`);
  }
  return parts.join(new_string);
}
