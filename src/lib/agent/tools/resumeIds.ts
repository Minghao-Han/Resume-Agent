import type { ExperienceBrief } from "./resumeData";

export function createResumeIds() {
  const experiences = new Map<string, string>();
  const highlights = new Map<string, string>();
  const storedHighlights = new Map<string, string>();

  function experienceId(id: string): string {
    const short = experiences.get(id) ?? `e${experiences.size + 1}`;
    experiences.set(id, short);
    return short;
  }

  function highlightId(id: string): string {
    const short = highlights.get(id) ?? `h${highlights.size + 1}`;
    highlights.set(id, short);
    storedHighlights.set(short, id);
    return short;
  }

  return {
    experienceId,
    highlightId,
    storedHighlightId(id: string): string {
      const stored = storedHighlights.get(id);
      if (stored === undefined) throw new Error(`Unknown highlight ID: ${id}`);
      return stored;
    },
    project(entries: ExperienceBrief[]): ExperienceBrief[] {
      return entries.map((entry) => ({
        ...entry,
        id: experienceId(entry.id),
        highlights: entry.highlights.map((highlight) => ({ ...highlight, id: highlightId(highlight.id) })),
      }));
    },
  };
}

// Task inputs are owned by a single run and are released when the runtime releases them.
export const resumeIdsByInput = new WeakMap<object, ReturnType<typeof createResumeIds>>();
