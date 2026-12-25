# Resume One-Page Fitting

**Length requirement for this resume: it must fill exactly one page.** After every compile, read
`pageCount` and `fillRatio` from the `compile_document` result:

- The target is `pageCount` equal to 1 **and** `fillRatio` of at least 0.9.
- `pageCount` above 1 (or `fillRatio` above 1): the resume is too long — shrink it with the ordered
  algorithm in Section 2.
- `pageCount` equal to 1 and `fillRatio` below 0.9: the resume is too short — fill it with the three
  tiers in Section 4.
- After every change, compile again and re-check. The resume is done only when it compiles and meets
  the target.

Fit the content onto exactly one page through a strict, ordered adjustment algorithm — never arbitrary
trimming or padding.

## 1. Selection principle

Which content belongs on the resume for this JD was decided before this step. This skill picks up
after that: given already-selected content, fit it onto one page. The one thing carried over is the
relevance ordering that selection produced — it's also what decides *which* item gets cut first below
(Step B, and the guardrails in Section 3).

## 2. Too long: the adjustment algorithm

**Top-level rule: fix length via LAYOUT first, and only touch CONTENT if layout adjustments alone
can't bring it to one page.** Content is the harder-to-reverse, higher-cost lever — exhaust layout
options first. Change size and spacing through the template's own parameters when it exposes them;
otherwise adjust the existing `#set text(...)` / `#set par(...)` rules. When the template has no
`#set par` rule, adding a single `#set par(leading: ...)` line for fitting is allowed.

### Step A — Layout adjustments (try first, in this order)

1. **Font size**: adjust body text within the **10–12pt** range. Do not go below 10pt for body text
   regardless of how much space is needed — readability is a hard floor, not a soft preference.
2. **Line spacing**: reduce line spacing next, but only down to the point where lines remain clearly
   separated. Two hard constraints:
   - No visual overlap between lines.
   - No lines touching/crowding each other (there must be visible whitespace between lines, even if
     tight).
   If tightening line spacing further would violate either constraint, stop — move to content
   adjustments instead of pushing spacing past readability.

Only proceed to Step B if Step A's full range has been used and the resume still exceeds one page.

### Step B — Content adjustments (only after Step A is exhausted)

**Section priority — cut from these in this exact order** (least expendable last, i.e. protect
Experience the longest):

1. Relevant Courses *(cut/shrink first)*
2. Skills
3. Projects
4. Experience *(cut last — most valuable section, touch only if the other three are already fully
   exhausted)*

**Experience > Project by default** — work experience outranks projects, so when both need trimming,
exhaust Project cuts first, and never cut a work-experience highlight to keep a lower-relevance
project highlight. Exception: a project highly relevant to the target job/company is on par with (or
above) a less-relevant Experience entry, per the Section 1 relevance test applied per-item, not
per-section. When relevance is ambiguous rather than clearly high, default back to protecting
Experience. This exception only reorders *which specific item* gets cut first — it doesn't change the
overall Courses → Skills → Projects → Experience section pass order.

For each section, before applying the general trimming method below, apply this section-specific
pre-filter:

> **Skills / Relevant Courses only**: before deleting anything else, first remove any item whose
> competency is *already demonstrated elsewhere* on the resume (e.g., a skill visibly used in a
> Project or Experience bullet doesn't also need its own line in the Skills list). This is a
> redundancy cut, not a value cut — it should always be applied before cutting anything that adds new
> signal.

**Within a given section, the trimming method priority is:**

1. **If the item is a bullet point → shorten the sentence first** (tighten wording, cut filler,
   combine clauses) rather than deleting it outright. Cut words, don't rewrite from scratch — keep the
   verb, the result, and the number intact; if a cut would remove the quantified result rather than a
   filler word, that bullet is a deletion candidate (step 2 below), not a shortening candidate.
2. **If shortening isn't enough and the section is Experience specifically**: check how many bullets
   that experience entry currently has.
   - If it has **more than 2 bullets**, delete one bullet from it (delete the weakest/least
     role-relevant one, not just the last one).
   - If it already has **2 or fewer bullets**, do not delete further from this entry — move on to the
     next content-adjustment target in the section priority order instead. (Don't hollow out an
     experience entry below 2 bullets just to save space; that damages the resume more than it helps.)

### Full decision flow (pseudocode)

```
while compile().pageCount > 1:
    if font_size > 10pt:
        shrink_font()                  # down to the 10pt floor
        continue
    if line_spacing_can_tighten():     # down to the no-overlap / no-crowd floor
        tighten_line_spacing()
        continue

    # layout exhausted — move to content, in section order
    for section in [RelevantCourses, Skills, Projects, Experience]:
        if section in (Skills, RelevantCourses):
            remove_items_redundant_with_other_sections(section)
            if compile().pageCount <= 1: break

        for item in section.items:
            if item.is_bullet_point:
                shorten_sentence(item)
                if compile().pageCount <= 1: break
                if section == Experience and item.entry.bullet_count > 2:
                    delete_weakest_bullet(item.entry)
                else:
                    continue  # move to next item/section, don't force-cut
        if compile().pageCount <= 1: break
```

In practice, make several of these changes in one edit when the overflow is large, then compile once —
every compile costs a step.

## 3. Guardrails

- Never drop body font below 10pt or compress spacing until lines touch — readability failures
  undermine every other optimization.
- Never cut an Experience entry down to 0–1 bullets just to hit one page; if content cuts alone can't
  close the gap without violating this, drop a whole weaker highlight instead of shrinking a strong one
  more aggressively.
- Always re-check the Section 1 relevance test after every cut — if you're forced to a hard choice
  between two items, keep the one more clearly tied to the target job/company, regardless of which
  section priority order says to touch first. (This is the same principle behind the
  Experience-vs-Project exception above — relevance can override default section ordering, but only
  when relevance is clearly, not marginally, higher.)

## 4. Too short: filling leftover space

The reverse problem: all selected content is placed and `fillRatio` is still below 0.9. Don't fill it
by padding — each tier below has a different lever, tried in this order, and nothing gets added that
wouldn't independently pass the relevance test against the JD.

### Tier 1 — A little leftover space: layout, not content

If the gap is small, close it the same way Section 2 closes an overflow, just in reverse: increase body
font size (up to the 12pt ceiling) or loosen line spacing slightly (only enough to look intentional,
not so much that sections start to feel disconnected). Don't reach for new content to soak up a gap
this small.

### Tier 2 — A moderate amount of leftover space: deepen what's already there

Before adding anything new, check whether an experience entry already on the resume has another saved
highlight that didn't make the first cut: call `list_supplementary_highlights` once, passing in
`excludeHighlightIds` the ids of every highlight already on the resume; it lists each unused highlight
id with its one-line summary and tags under its experience. This is the only way to obtain unused
highlights, and Tier 1 never calls it. Fetch the one you add with `get_highlights` and add it as a new
bullet to that entry rather than introducing a new section. Prefer
deepening the entries that already rank highest in relevance/recency — they're the ones that most
naturally absorb extra space and benefit from more evidence. Every added bullet still has to meet the
normal bar: outcome-oriented, quantified wherever the saved data has a number (prefer quantified highlights), no invented numbers.

### Tier 3 — A lot of leftover space: add a secondarily-relevant entry

Only reach for this once Tiers 1–2 genuinely can't close the gap. Add a further experience entry from
the unused highlights (from the same `list_supplementary_highlights` result as in Tier 2; never call it a
second time) and test its relevance: "which JD requirement
does this support?" — it doesn't need to be a top-tier match (a top match would already be on the
resume), but it needs a real, defensible connection to the target role, not just "impressive in
general." Place it in its section by the reverse-chronological rule; work experience still ranks
ahead of projects.

If `list_supplementary_highlights` is not among your tools or returns no experience, stop after Tier 1 and say in your explanation
that the page is not fully filled; never invent content to fill it.
