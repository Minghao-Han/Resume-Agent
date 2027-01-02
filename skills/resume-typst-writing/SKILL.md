# Writing the Resume in Typst

- Use supplied profile and experience facts. Preserve personal bindings and fill them only from saved data, or leave a clear placeholder and mention it in the explanation. Treat template examples as layout material.
- Keep imports, section order, setup, helper definitions and helper signatures. Fill the template's existing calls. Use raw markup only where the template has no helper. Keep page dimensions and margins.
- Group bullets under their own experience. Use work and project sections according to the experience type and order entries newest first within a section. Order bullets by relevance within an entry. Use saved dates and a saved location only when the template has a slot.
- Add GitHub and LinkedIn only when saved. Select relevant skills from the saved profile list and group by its categories where the template supports them. Use matching JD terminology only for the same skill.
- Use Typst single asterisks for bold. Follow the template's structural styling. In a bullet, emphasize at most one metric or JD-relevant term.
- Escape literal citation-like `@` and money-like `$` in markup as `\@` and `\$`. Use `_#(degree)_` for interpolation next to underscores.

## Draft edits

For a new resume, send the complete Typst in `source`. For refinement, call with empty arguments to obtain the draft ID of the current resume.

Edit with the returned `draftId`, `file_path: "resume.typ"`, `old_string`, and `new_string`. Preserve exact indentation and line breaks. Use enough text to match one location. Set `replace_all` to true to edit every exact match, or use an empty `new_string` to delete text.
