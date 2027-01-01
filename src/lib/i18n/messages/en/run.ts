export const run = {
  phase: {
    planning: "Planning…",
    resolving: "Matching skills…",
    running: "Running",
    succeeded: "Done",
    failed: "Failed",
  },
  task: {
    status: { pending: "Waiting", running: "Running", succeeded: "Done", failed: "Failed", skipped: "Skipped" },
    tier: { fast: "Fast model", standard: "Standard model", strong: "Strong model" },
    usage: "{seconds} s · {input} in / {output} out",
  },
  result: {
    failed: "The run failed: {reason}",
    failedUnknown: "The run failed for an unknown reason.",
  },
  panel: {
    fromCache: "Cached plan",
    progress: "{finished} / {total}",
    progressLabel: "Task progress",
    stayHint: "Stay on this page. Leaving doesn't stop the run, but you lose its result.",
    connectionLost: "Connection lost. Below is the progress before that.",
    generatedSkill: "New skill",
    writeResumeTitle: "Write the first draft",
    fitResumeTitle: "Fit the layout",
    resolverTitle: "Match skills",
  },
  entry: {
    thinking: "Thinking",
    toolCall: "Call {tool}",
    result: "Result",
  },
};
