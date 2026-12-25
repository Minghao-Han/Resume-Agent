# Workflow: generate a resume for a JD (resume-generation)

The input of this run is `{ jdText, jdIsUrl, templateId }`: `jdText` is the job description (JD), `jdIsUrl` says whether it is a link, and `templateId` is the resume template used this time. Follow the steps below to generate a Typst resume tailored to this JD.

1. **Read the JD**: when the run input's `jdIsUrl` is true, `jdText` is a link, and the web page must be fetched to get the JD text; otherwise `jdText` itself is the JD text.
2. **Analyse the JD**: from the JD text that was read, extract the target company, role, keywords and requirements.
3. **Survey the experience library and personal information**: list all of the user's saved experiences with their highlight summaries, and read the personal information. This step does not depend on the JD and runs at the same time as reading and analysing the JD.
4. **Select highlights**: compare the JD analysis from step 2 with the experience summaries from step 3, and select the highlights this resume uses.
5. **Generate the resume**: from the JD analysis of step 2, the experience summaries of step 3 and the highlights selected in step 4, generate the complete Typst resume with the template given in the run input.
6. **Review the resume**: check the resume generated in step 5 against the JD analysis of step 2 and the user's saved data (the highlights selected in step 4 and the personal information), and list the issues found.
