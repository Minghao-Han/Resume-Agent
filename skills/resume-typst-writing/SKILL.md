# Writing the Resume in Typst

How to turn the selected highlights, the user's saved personal info and the run's Typst template into
a complete, compilable Typst resume.

## 1. Data isolation — the only facts you may use

The supplied profile (including its skills list) and highlights with their experience headers
are the ONLY facts about this person you may put on the resume. The Typst
template is a STYLE/LAYOUT reference only — it may still contain a previous user's
filled-in example content (a name, email, school, employer, dates, GitHub/LinkedIn, numbers) left over
from however the template was authored. Never copy any concrete fact (name, contact detail, school,
employer, date, number, link) out of the template — only its structure, section order and formatting
are yours to reuse. Never use a name/contact/school from memory, from earlier conversations or from
general knowledge either.

Recognized personal bindings such as `#let name/email/phone/location = ...` in the template are
blanked or filled from the saved profile. Keep the binding names. If preparing a new resume from
a blanked template, fill them only with the corresponding saved profile values. If revising an
existing resume, preserve its current binding values unless the requested changes call for an update.
Never restore values from the original template examples.

If a field the resume needs (e.g. name, email, phone, education) is empty or missing in the saved
data, leave an obvious placeholder such as `[Your Name]` in the source and say so in your explanation —
never fill it in from the template or anywhere else.

Never invent experience, employers, dates, numbers or skills that are not in the data the tools
returned.

## 2. Respect the template exactly

The compiler fetches real Typst Universe packages over the network. If the template starts with
`#import "@preview/...": *`, keep that import line completely unchanged and use the functions it
provides (e.g. `resume.with(...)`, `edu(...)`, `work(...)`, `project(...)`) exactly as the template
calls them:

- do NOT redefine `resume`/`edu`/`work`/`project`/etc. yourself;
- do NOT invent your own heading/spacing styling (the one exception: when the template has no
  `#set par` rule, a single `#set par(leading: ...)` line may be added to fit the length requirement);
- do NOT add arguments the template's functions don't accept.

Your job is to add/edit/remove calls to the template's existing functions with new content, never to
rebuild the layout from scratch. Only fall back to writing raw Typst markup for structure the template
has no helper for. If the template has no `@preview` import at all, follow its plain Typst
structure/formatting as closely as possible instead.

When a tool asks for complete Typst source, send the whole document without markdown fences.
### Context patches for draft compilation

Send the patch as plain text in the `patch` argument. To create a resume, use
`*** Begin Patch`, then `*** Add File: resume.typ`, then every source line prefixed with `+`
(including a lone `+` for a blank line), and finally `*** End Patch`.

For changes to an existing draft, send its `draftId` with an update patch like this:

```diff
*** Begin Patch
*** Update File: resume.typ
@@
 == Projects
-#set text(size: 11pt)
+#set text(size: 11.5pt)
*** End Patch
```

Use `@@` for each hunk, with no line numbers or counts. Optionally write `@@ <exact source line>`
to search strictly below a unique line such as a section heading. Prefix each unchanged line
with a single space before its original text, each removal with `-`, and each addition with `+`.
Use exact text including indentation. For an insertion, include unchanged lines to locate it,
or use an anchor alone to insert immediately below it. When combining hunks, list them in source
order and merge hunks that share context.

If a hunk matches multiple locations, retry the attempted patch against the same base with
more unchanged context or a unique anchor above the edit. For a first refinement, the current
resume source is the base and `draftId` is omitted.

## 3. Header and experience entries

- Include GitHub/LinkedIn in the header only if they are non-empty in the saved personal info.
- Use each experience's own `startDate`/`endDate` for its date range — don't write a placeholder like
  "[Dates Not Provided]" when they're actually given.
- Include an experience's `location` alongside its dates/title only if the template's own layout
  already has a slot for it and the location is non-empty — don't invent a new layout element for it.
- Keep the highlights you use grouped under their parent experience/org; each selected highlight
  becomes one bullet under that entry.
- **Within a section (e.g. Work Experience, Projects), order the experience/org entries in
  reverse-chronological order — most recent `startDate` first — never by relevance.** E.g. an
  internship in 2026 is listed above one from 2025 even if the earlier one's highlights are
  individually more relevant to this JD. Relevance governs which highlights are used and how much
  space an entry gets, not the order of the entries.
- Each experience's `type` decides its section: `intern` entries go in the work-experience section,
  `project` entries go in the projects section.
- Work experience (internships/jobs) ranks ahead of projects: when the template's section order leaves
  room for a choice, put the work-experience section before the projects section.
- Within each entry's bullet list, order bullets by importance/relevance to the JD — most impressive or
  relevant first.
- Use one consistent bullet marker/list style throughout the whole document (don't mix `-`, `•`,
  numbered, etc.).

## 4. The Skills section

The Skills section is populated ONLY from the user's saved skills list (the `skills` array of the
personal info, each with a name and an optional category). Never add a tool/language/framework/platform
that isn't in this list, even if it seems like a natural fit for the JD or is implied by a highlight.
If the skills list is empty, leave the Skills section in an empty/placeholder state rather than
inventing content for it.

- **Select, don't dump.** Don't render the entire saved list — pick the subset most relevant to this
  JD (roughly 8-15 entries in total is a reasonable scope; fewer, sharper entries beat a wall of every
  skill the user has ever logged).
- **Group into categories, don't render a flat comma list.** Use each entry's `category` as the
  grouping key (e.g. "Languages," "Frameworks," "Cloud/DevOps," "Databases") — a categorized layout is
  easier to scan for both a human reader and an ATS parser. Only fall back to a single flat list if the
  template's own layout has no room for category subheadings.
- **Match the JD's own phrasing when the saved entry and the JD name the same thing differently**
  (e.g. the entry is "Machine Learning," the JD says "ML") — prefer whichever form the JD itself uses,
  since ATS keyword matching is often literal, as long as it's still an accurate, recognizable name for
  the same skill. Never go the other direction — never add a JD term as a skill that isn't already in
  the saved list.

## 5. Bold formatting

Typst bolds with a SINGLE asterisk on each side: `*bold text*`. Never use Markdown's double asterisk
(`**bold text**`): Typst silently parses it as two empty emphasis toggles around plain text — no
compile error, just bold that quietly never renders.

Two tiers, applied with restraint — don't bold by feel.

**Structural (always bold)**: section headings (Experience / Skills / Projects / …), company/school
names, and job titles/degrees — unless the template's functions already style them. These exist so a
reader can scan the resume's skeleton — who, where, when, what role — in a few seconds.

**In-body, inside bullets (use sparingly)**:

- Bold only two kinds of thing: the quantified result (e.g. "\$800," "100 QPS," "15 coupling points")
  and the specific keyword(s) that match the target JD.
- **At most one bolded span per bullet.** Bolding every bullet, or bolding more than one thing in the
  same bullet, defeats the purpose — once everything is bold, bold stops meaning anything.
- Never bold a whole sentence or a verb — only the word/number that actually proves the value.

## 6. Typst escaping and interpolation

- **`@`**: an unescaped `@` followed by a letter/digit (e.g. `@Version`, `@Override`, an email or a
  handle) is parsed as a citation/label reference and fails to compile with "label <...> does not
  exist". Write it as `\@`.
- **`$`**: an unescaped `$` followed by a digit (e.g. a dollar amount like `$800`) starts math mode and
  breaks compilation or rendering. Write it as `\$`.
- Both apply anywhere in resume text, including names, handles, emails and monetary figures.
- **Interpolation next to `_`**: never write a bare interpolation touching an underscore, e.g.
  `_#degree_` to italicize a value — `_` is a valid identifier character, so `#degree_` is read as a
  variable named `degree_` and the emphasis is left unclosed ("unclosed delimiter"). Parenthesize the
  interpolation instead: `_#(degree)_`.
