# Writing the Resume in Typst

- Use supplied profile and experience facts. Preserve personal bindings and fill them only from saved data, or leave a clear placeholder and mention it in the explanation. Treat template examples as layout material.
- Keep imports, section order, setup, helper definitions and helper signatures. Fill the template's existing calls. Use raw markup only where the template has no helper. Keep page dimensions and margins.
- Group bullets under their own experience. Use work and project sections according to the experience type and order entries newest first within a section. Order bullets by relevance within an entry. Use saved dates and a saved location only when the template has a slot.
- Add GitHub and LinkedIn only when saved. Select relevant skills from the saved profile list and group by its categories where the template supports them. Use matching JD terminology only for the same skill.
- Use Typst single asterisks for bold. Follow the template's structural styling. In a bullet, emphasize at most one metric or JD-relevant term.
- Escape literal citation-like `@` and money-like `$` in markup as `\@` and `\$`. Use `_#(degree)_` for interpolation next to underscores.

## Draft patches

Send plain text between `*** Begin Patch` and `*** End Patch`. For a new draft, use `*** Add File: resume.typ` and prefix each source line with `+`. To edit a draft, use `*** Update File: resume.typ` and the base draft ID. The first refinement uses the current resume as its base and omits the ID.

Each edit hunk starts with `@@`, optionally followed by an exact anchor line above the edit. Prefix context with a space, removals with `-`, and additions with `+`. Use exact indentation and enough context for a unique match. On an ambiguous patch, retry the same base with more context or a distinctive anchor. Keep hunks in source order and combine overlapping context.
