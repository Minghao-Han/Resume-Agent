# Resume Tailor Agent — notes for Claude Code sessions in this repository

The app itself no longer reads this file. Since the migration to the project's own agent framework
(`src/lib/framework/`, `src/lib/agent/`), every in-app model call is an HTTP call to the model
configured on `/settings`, and the app's behaviour is defined by the skill files under the top-level
`skills/` directory. This file only informs Claude Code when it is used to develop the project.

## What this project is

A personal, local-first full-stack app (Next.js + Prisma) that helps tailor resumes to job
descriptions. Its data (experiences, personal info, resume templates, generated resumes) lives in the
database — a local SQLite file by default, or a Turso database when one is configured on `/settings`.

## Where behaviour lives

- `skills/` — the built-in skills the app loads (planning, resume generation steps, refinement,
  highlight extraction, the assistant drawer, and the knowledge skills they reference).
  `skills/README.md` explains them for humans.
- The in-app assistant drawer is the only path allowed to write skill files, through its own tools.
  No other run (generation, refinement, extraction) has a tool that writes skills.
- Design docs: `docs/design/backend/agent-framework.md`, `docs/design/backend/database.md`,
  `docs/design/frontend.md`.

## Product rules the skills encode

- STAR-Q extraction: one Experience can contain several Highlights, each with Situation, Task,
  Action, Result, Quantify and a resume bullet. Bullets the user already wrote are kept verbatim.
  Never invent a number; ask when the raw text has none.
- A generated resume must fit on one Typst page; shorten bullets before adding sections.
- Never fabricate experience, metrics or dates that are not in the user's saved data.
- Within a resume section, entries are ordered most recent first.
