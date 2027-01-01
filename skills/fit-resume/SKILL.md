# Fit the resume (fit-resume)

Fit the supplied draft to one readable page. Start with `draftId`, its exact editable `authoredSource`, and the latest compile `diagnostics`. Use `highlightPriorities` to protect evidence that matters most for the JD. Retain the ID and highlight list of the best compiled draft so you can select it if a later edit makes the resume worse.

1. **Check the draft.** Follow the fitting guide's page and fill targets. Inspect possible collisions and the text around a page break before choosing what to change. Keep template structure, section heading styles and separators. If compilation failed, use the diagnostics to repair the source.
2. **Edit and compile.** Send `draftId`, `file_path: "resume.typ"`, exact `old_string` and `new_string`, and `highlightIds` for the complete revised draft. Match the text you authored in that version, including whitespace and newlines. Use enough context for a single match. If an edit fails to match, retry against the same version with more context. Keep the highlight IDs aligned with the selected version when adding, removing or reverting bullets.
3. **Add material when useful.** Call `list_supplementary_highlights` only when the compile measurements show meaningful room for more content. Send every ID already in the draft as `excludeHighlightIds`. Use a returned `summary` directly as the saved bullet. Preserve confirmed facts when shortening bullets.
4. **Submit the selected version.** Submit its `draftId` and the exact `highlightIds` for that version. Copy `company` and `role` from the run input. Preserve relevant details from the supplied `explanation` and briefly report material changes, unresolved layout or compile issues, and any placeholders in the language named by `language`. If no draft compiled, return the most useful recoverable version and report the compile errors.

Send only the exact fragments needed to edit a draft. Keep tool explanations brief.
