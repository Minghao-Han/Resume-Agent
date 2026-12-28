import { errorInfo, type ErrorInfo } from "../errors";
import { toJsonSchema } from "./jsonSchema";
import type { SkillSet } from "./skill";
import type { Tool } from "./tool";
import type { JsonSchema, LlmToolSpec } from "./types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The spec without the pinned top-level properties (dropped from `properties` and `required`). Does not mutate `spec`. */
export function hidePinnedParams(spec: LlmToolSpec, pinned: Record<string, unknown> | undefined): LlmToolSpec {
  if (!pinned || Object.keys(pinned).length === 0) return spec;
  const isPinned = (key: string) => Object.hasOwn(pinned, key);
  const parameters: JsonSchema = { ...spec.parameters };
  if (isPlainObject(parameters.properties)) {
    parameters.properties = Object.fromEntries(Object.entries(parameters.properties).filter(([key]) => !isPinned(key)));
  }
  if (Array.isArray(parameters.required)) {
    const required = parameters.required.filter((key) => typeof key !== "string" || !isPinned(key));
    if (required.length > 0) parameters.required = required;
    else delete parameters.required;
  }
  return { ...spec, parameters };
}

/** Pinned values merged over the model's arguments; non-object arguments are replaced by the pinned object. */
export function applyPinnedArgs(args: unknown, pinned: Record<string, unknown> | undefined): unknown {
  if (!pinned) return args;
  return isPlainObject(args) ? { ...args, ...pinned } : { ...pinned };
}

/** Pinned keys the tool's own zod schema rejects; issues on keys left to the model do not count. */
function rejectedPinnedKeys(tool: Tool, pinned: Record<string, unknown>): Set<string> {
  const parsed = tool.inputSchema.safeParse(pinned);
  const rejected = new Set<string>();
  if (parsed.success) return rejected;
  for (const issue of parsed.error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && Object.hasOwn(pinned, key)) rejected.add(key);
  }
  return rejected;
}

/** Problems with every step skill's toolArgs, each naming the skill. */
export function findToolArgProblems(set: SkillSet, tools: Tool[]): ErrorInfo[] {
  const problems: ErrorInfo[] = [];
  for (const step of set.steps.values()) {
    if (!step.toolArgs) continue;
    // Only a human-written skill file may pin arguments; the resolver never produces them.
    if (step.generated) {
      problems.push(errorInfo("GENERATED_SKILL_PINS_ARGS", { skill: step.name }));
      continue;
    }
    for (const [toolName, pinned] of Object.entries(step.toolArgs)) {
      if (!step.tools.includes(toolName)) {
        problems.push(errorInfo("SKILL_PINS_ARGS_OF_UNLISTED_TOOL", { skill: step.name, tool: toolName }));
        continue;
      }
      const tool = tools.find((t) => t.name === toolName);
      if (!tool) continue; // an unregistered tool is reported by findSkillProblems
      const schema = toJsonSchema(tool.inputSchema);
      const properties = isPlainObject(schema.properties) ? schema.properties : {};
      const rejected = rejectedPinnedKeys(tool, pinned);
      for (const key of Object.keys(pinned)) {
        if (!Object.hasOwn(properties, key)) {
          problems.push(errorInfo("SKILL_PINS_UNKNOWN_ARG", { skill: step.name, tool: toolName, arg: key }));
        } else if (rejected.has(key)) {
          problems.push(errorInfo("SKILL_PINS_INVALID_ARG", { skill: step.name, tool: toolName, arg: key }));
        }
      }
    }
  }
  return problems;
}
