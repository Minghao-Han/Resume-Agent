import type { Messages } from "../zh";

export const generate: Messages["generate"] = {
  result: {
    done: "The resume is ready.",
  },
  notes: {
    reviewIssues: "The review found these issues:\n{issues}",
    reviewSkipped: "Review skipped: no review-resume task succeeded in this run.",
    reviewFailed: "Couldn't read the review result: {detail}",
    overPageLimit: "Downloadable draft generated. It still spans {count} pages.",
    compileFailed: "The final source doesn't compile: {errors}",
    compileCheckFailed: "The compile check failed: {detail}",
    issueLine: "- {issue}",
  },
  usage: {
    duration: "{seconds} s",
    tokens: "tokens input {input} / output {output}",
    pages: { one: "{count} page", other: "{count} pages" },
    fill: "{percent}%",
  },
  header: {
    title: "Generate resume",
    subtitle: "Paste a job description, pick a template, and the model does the rest.",
    backToChat: "Back to conversation",
    editSource: "Edit source",
  },
  template: {
    label: "Template",
    defaultOption: "{name} (default)",
    placeholderEmpty: "No templates yet",
    placeholderFailed: "Couldn't load templates",
    loadFailed: "Couldn't load the templates: {reason}",
    none: "No templates yet. Create one in {templates}, then come back.",
  },
  jd: {
    label: "Job description",
    placeholder: "Paste the full job description, or a link to it (starting with http(s)://)",
    hintEmpty: "A fuller description gives a better match.",
    hintUrl: "This is read as a link. If it can't be opened, paste the text instead.",
    length: { one: "{count} character", other: "{count} characters" },
  },
  configMissing: {
    text: "Model settings are incomplete (missing: {missing}). {settings} to finish them, then generate again.",
    link: "Open Settings",
  },
  actions: {
    generate: "Generate",
    regenerate: "Regenerate",
    generating: "Generating…",
    downloadPdf: "Download PDF",
    save: "Save",
    saving: "Saving…",
  },
  regenerateConfirm: {
    title: "This resume isn't saved",
    description: "Regenerating replaces it, including changes you made in the conversation. This can't be undone.",
    confirm: "Discard and regenerate",
    cancel: "Keep editing",
  },
  chat: {
    placeholderRefine: "Ask for changes to the resume…",
    placeholderBeforeFirst: "Generate a resume first, then ask for changes here",
  },
  resume: {
    nameLabel: "Name",
    namePlaceholder: "Resume name (default: role-company)",
    defaultName: "Resume {date}",
    unsaved: "Unsaved",
    saved: "Saved",
  },
  target: {
    detected: "Detected: {company} · {role}",
    unknownCompany: "(unknown company)",
    unknownRole: "(unknown role)",
  },
  preview: {
    title: "Preview",
    emptyTitle: "Your resume will appear here",
    emptyHint: "Paste a job description on the left, then select “Generate”.",
    generating: "Generating the resume",
  },
  toast: {
    saved: "Saved “{name}”",
    savedHint: "Find it in Resumes.",
    saveFailed: "Not saved: {reason}",
    saveFailedHint: "The resume is still on this page. Try again.",
    pdfFailed: "Couldn't create the PDF: {reason}",
    pdfFailedHint: "Fix the compile error shown in the preview, then download again.",
  },
};
