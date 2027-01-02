# Workflow: generate a resume for a JD (resume-generation)

Plan these five tasks with the specified direct dependencies. The application supplies each task with the materials it needs.

1. **Analyse the JD** (`analyze-jd`, depends on `[]`): read the submitted job description or link and extract the target company, role, keywords and requirements.
2. **Select highlights** (`select-highlights`, depends on `[1]`): compare the saved highlights with the JD analysis and choose those relevant to the role.
3. **Write the first draft** (`generate-resume`, depends on `[1, 2]`): write and compile a complete first draft using the template, profile, selected highlights and JD analysis. Submit its draft ID.
4. **Fit the layout** (`fit-resume`, depends on `[3]`): inspect the current draft and compile diagnostics, make any necessary edits and select the final draft ID.
5. **Review the resume** (`review-resume`, depends on `[4]`): check the selected final Typst source against the template and report any issues.
