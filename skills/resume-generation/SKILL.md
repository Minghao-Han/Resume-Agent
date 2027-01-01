# Workflow: generate a resume for a JD (resume-generation)

The application provides the submitted job description (JD) or link, experience list, profile, and template. Plan the four steps below. The application supplies each step with the materials it needs.

1. **Analyse the JD**: inspect the input and read the submitted job text or link and extract the target company, role, keywords and requirements.
2. **Select highlights**: read the user's supplied experience highlights, compare them with the JD analysis from step 1, and select the highlights this resume uses.
3. **Generate the resume**: from the JD analysis of step 1 and the highlights selected in step 2, generate the complete Typst resume with the template given in the run input.
4. **Review the resume**: check the Typst source generated in step 3 against the template given in the run input, and list where it does not follow the template.
