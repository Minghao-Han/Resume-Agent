# Workflow: generate a resume for a JD (resume-generation)

The input of this run is `{ jdText, jdIsUrl, templateId }`: `jdText` is the job description (JD), `jdIsUrl` says whether it is a link, and `templateId` is the resume template used this time. Follow the steps below to generate a Typst resume tailored to this JD.

1. **Read the JD**: when the run input's `jdIsUrl` is true, `jdText` is a link, and the web page must be fetched to get the JD text; otherwise `jdText` itself is the JD text.
2. **Analyse the JD**: from the JD text that was read, extract the target company, role, keywords and requirements.
3. **Select highlights**: list the user's saved experiences with their highlight summaries, compare them with the JD analysis from step 2, and select the highlights this resume uses.
4. **Generate the resume**: from the JD analysis of step 2 and the highlights selected in step 3, generate the complete Typst resume with the template given in the run input.
5. **Review the resume**: check the Typst source generated in step 4 against the template given in the run input, and list where it does not follow the template.
