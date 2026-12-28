import type { Messages } from "../zh";

/** Messages of the resumes page. Keys mirror messages/zh/resumes.ts. */
export const resumes: Messages["resumes"] = {
  title: "Resumes",
  noTarget: "No job",
  search: {
    placeholder: "Search by name, company or role",
    label: "Search resumes",
    noMatch: "No resumes match “{query}”.",
    clear: "Clear search",
  },
  loadFailed: {
    title: "Couldn't load your resumes",
    hint: "If you just changed the database settings, check {settings}, then try again.",
    retry: "Try again",
  },
  empty: {
    title: "No resumes yet",
    hint: "Paste a job description and your first one is ready in a minute or two.",
    action: "Generate resume",
  },
  header: {
    generated: "Generated {date}",
    generatedWithPages: { one: "Generated {date} · {count} page", other: "Generated {date} · {count} pages" },
    unsaved: "Unsaved",
  },
  actions: {
    discard: "Discard changes",
    save: "Save",
    saving: "Saving…",
    editSource: "Edit source",
    downloadPdf: "Download PDF",
    generatingPdf: "Preparing…",
    delete: "Delete resume",
  },
  sourceLabel: "Typst source",
  selectHint: "Select a resume on the left.",
  discardConfirm: {
    title: "Discard changes to the source?",
    description: "Unsaved changes are lost and the resume returns to its last saved version.",
    confirm: "Discard changes",
    cancel: "Keep editing",
  },
  deleteConfirm: {
    title: "Delete “{title}”?",
    description: "This can't be undone. PDFs you already downloaded aren't affected.",
    confirm: "Delete resume",
    cancel: "Keep",
  },
  toast: {
    saveFailed: "Not saved: {reason}",
    saveFailedHint: "Your changes are still here. Try again.",
    saved: "Source saved",
    savedHint: "The PDF is updated too.",
    pdfNotUpdated: "Source saved, but the PDF wasn't updated",
    pdfCompileFailedHint: "Fix the source and save again to update the PDF. Compiler message: {reason}",
    pdfUploadFailedHint: "{reason} Save again to update the PDF.",
    downloadStarted: "PDF download started",
    pdfFailed: "Couldn't create the PDF: {reason}",
    pdfFailedHint: "This resume's source doesn't compile. Select “Edit source” to see where it fails.",
    deleteFailed: "Not deleted: {reason}",
    deleteFailedHint: "The resume is still here. Try again.",
    deleted: "Deleted “{title}”",
  },
};
