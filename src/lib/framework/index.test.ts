import { describe, it, expect } from "vitest";
import * as api from "./index";

describe("framework public API", () => {
  it("exports the runtime facade and its building blocks", () => {
    expect(Object.keys(api).sort()).toEqual([
      "AgentRuntime", "EventBus", "HISTORY_LIMIT", "OpenAiLlmClient", "PlanCache", "SkillStore", "TaskFailure", "ToolRegistry",
      "consoleSubscriber", "createLlmClient", "defineTool", "jsonlSubscriber", "parseAgentFlags", "parseLlmConfig",
    ]);
  });

  it("does not export internals", () => {
    for (const name of ["runTask", "runSchedule", "createPlan", "resolveSkills", "validateResolution", "HookChain",
      "computeCacheKey", "callStructuredTool"]) {
      expect(api).not.toHaveProperty(name);
    }
  });
});
