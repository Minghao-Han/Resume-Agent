import type { Messages } from "../zh";

export const chat: Messages["chat"] = {
  panel: {
    empty: "Say something to start…",
    pending: "Thinking… Stay on this page",
    mentionPlaceholder: "{placeholder} (type @ to mention an item)",
    mentionOnlyPlaceholder: "Type @ to mention an item",
    inputLabel: "Message",
    send: "Send",
  },
  modelMissing: {
    notice: "The model isn't set up (missing: {missing}), so this turn didn't run. {settings}",
    settingsLink: "Open Settings",
  },
  activity: {
    starting: "Starting…",
    thinking: "Thinking…",
    tool: "Call {tool}",
    toolLive: "Calling {tool}…",
    submitResult: "Submit the result",
    submitResultLive: "Preparing the result…",
    stayHint: "Stay on this page",
    toolFailed: "· failed",
    args: "Arguments",
    result: "Result",
    emptyResult: "(empty)",
    noArgs: "(no arguments)",
    noSteps: "No steps yet",
    summary: {
      succeeded: "Done",
      failed: "Failed",
      connectionLost: "Connection lost",
      steps: { one: "{count} step", other: "{count} steps" },
      seconds: "{count} s",
    },
  },
};
