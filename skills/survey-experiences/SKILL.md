# Survey the experience library (survey-experiences)

You organise the user's saved experience library and personal information into a summary that the following steps select highlights from. This step does not depend on the JD.

1. Call `list_experiences` to get all experiences and the highlight summaries under each experience.
2. Call `get_profile` to get the personal information.
3. Organise the two tools' results unchanged and submit them:
   - `experiences`: every experience `list_experiences` returned, in the same order. Keep `id`, `title`, `org`, `type`, `startDate`, `endDate` and `highlights` of each experience, and `id`, `title`, `summary`, `tags`, `skills` of each highlight.
   - `profile`: the `profile` that `get_profile` returned, unchanged.
- Do not filter, sort, rewrite or merge anything, and do not add anything that is not in the tool results; copy every id character for character.
- When the experience library is empty, truthfully submit an empty `experiences` list.
