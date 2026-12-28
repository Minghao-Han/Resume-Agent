import type { Messages } from "../zh";

/** Messages of the templates page. Keys mirror messages/zh/templates.ts. */
export const templates: Messages["templates"] = {
  title: "Templates",
  newName: "New template",
  select: {
    label: "Template",
    placeholder: "New template (unsaved)",
    defaultOption: "{name} (default)",
  },
  name: {
    label: "Name",
    placeholder: "Template name",
  },
  actions: {
    create: "New",
    makeDefault: "Set as default",
    delete: "Delete template",
    save: "Save",
    saveAsNew: "Save as new",
    saving: "Saving…",
  },
  badge: {
    compileFailed: "Doesn't compile",
    pages: { one: "{count} page", other: "{count} pages" },
  },
  listFailed: {
    title: "Couldn't load your templates:",
    hint: "Below is a blank starting point. Try again to see your saved templates.",
    retry: "Try again",
  },
  emptyHint: "No templates yet. Below is a starting point you can use as is. Adjust it, then select “Save as new” to make it your first template.",
  sourceLabel: "Typst source",
  previewHint: "The preview on the right updates as you edit.",
  status: {
    dirty: "Unsaved changes",
    unsavedNew: "Not saved yet",
    saved: "All changes saved",
  },
  deleteConfirm: {
    title: "Delete “{name}”?",
    description: "This can't be undone. Resumes generated with it aren't affected, but you can no longer pick it.",
    confirm: "Delete template",
    cancel: "Keep",
  },
  toast: {
    openFailed: "Couldn't open the template: {reason}",
    openFailedHint: "You're still on the previous template. Try selecting it again.",
    nameMissing: "The template needs a name",
    nameMissingHint: "Enter one, then save.",
    saved: "Saved “{name}”",
    savedHint: "Pick it the next time you generate a resume.",
    savedBrokenHint: "It doesn't compile yet, so generating a resume with it will fail.",
    saveFailed: "Not saved: {reason}",
    saveFailedHint: "Your changes are still here. Try again.",
    madeDefault: "“{name}” is now the default",
    madeDefaultHint: "It's preselected when you generate a resume.",
    makeDefaultFailed: "Not set as default: {reason}",
    makeDefaultFailedHint: "The default template hasn't changed. Try again.",
    deleteFailed: "Not deleted: {reason}",
    deleteFailedHint: "The template is still here. Try again.",
    deleted: "Deleted “{name}”",
  },
};
