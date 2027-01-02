# One-Page Fitting

Use the compiler's page count as the first gate. In initial generation, submit a readable single-page draft as soon as `fillRatio >= 0.95`, or when `remainingLines <= 4` and the ratio is at least 0.92. In refinement, aim for a single page and at least 0.90, keeping the user's requested edits first. A missing ratio is unknown. Preserve page dimensions and margins.

## Overflow

1. Try layout within existing template settings. Keep body text at 10–12 pt and visible line separation. Adjust font size first, then leading. A single leading rule is allowed when no paragraph rule exists. Batch obvious adjustments before compiling.
For initial generation: For overflow, try at most one readable layout adjustment. If the next compile still spans multiple pages, remove the weakest redundant bullet and its ID. If a wording edit leaves the page break unchanged, remove a whole low-priority bullet next. Reserve the last edit for content removal when overflow persists. Stop as soon as the one-page target is met.

For refinement, if readable layout still overflows, trim relevant courses, skills, projects, then work experience. Start with duplicates and low-relevance evidence. Shorten bullets before removing them, preserving outcomes and confirmed numbers. Protect relevant work entries with two bullets or fewer. Keep a project ahead of weaker work only when it uniquely supports a key JD requirement.

## Underfill

- Keep the best successful draft ID. If a filling attempt puts it back on two pages, submit the previous readable single-page draft. Avoid blank filler.
- With more room, deepen a relevant entry before adding another. Prefer evidence for an uncovered JD requirement. When needed, call `list_supplementary_highlights` once with IDs already used and reuse its saved bullets directly.
- If the tool reports `layoutFittingTried`, it already attempted small paragraph-spacing variants. Use content changes only when there is room for meaningful, relevant material.

Use the best successful draft when further changes would hurt clarity or relevance. Explain remaining fit or compile issues briefly. If no draft compiled, submit the last attempted draft and report its errors.
