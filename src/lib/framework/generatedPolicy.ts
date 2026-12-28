import { errorInfo, type ErrorInfo } from "../errors";
import type { Tool } from "./tool";
import type { Plan } from "./types";

/** A generated skill may not hold `sink` and `source` tools together, and a task bound to a
 *  generated skill with a `sink` tool may not depend on a task whose skill has a `source` tool. */
export type GeneratedSkillPolicy = { isolate: Array<{ sink: string; source: string }> };
export type ToolInfo = Pick<Tool, "name" | "access" | "tags">;

/** The names among `toolNames` of registered tools carrying `tag`, in the given order. */
function toolsTagged(toolNames: string[], tag: string, tools: ToolInfo[]): string[] {
  const byName = new Map(tools.map((t) => [t.name, t]));
  return toolNames.filter((name) => byName.get(name)?.tags?.includes(tag) ?? false);
}

/** Unknown tool names are ignored here (reported elsewhere). */
export function findGeneratedToolProblems(
  skill: { name: string; tools: string[] }, tools: ToolInfo[], policy?: GeneratedSkillPolicy,
): ErrorInfo[] {
  const problems: ErrorInfo[] = [];
  const access = new Map(tools.map((t) => [t.name, t.access]));
  for (const name of skill.tools) {
    const toolAccess = access.get(name);
    if (toolAccess !== undefined && toolAccess !== "read") problems.push(errorInfo("GENERATED_SKILL_WRITE_TOOL", { skill: skill.name, tool: name }));
  }
  for (const { sink, source } of policy?.isolate ?? []) {
    const sinkTools = toolsTagged(skill.tools, sink, tools);
    const sourceTools = toolsTagged(skill.tools, source, tools);
    if (sinkTools.length > 0 && sourceTools.length > 0) {
      problems.push(
        errorInfo("GENERATED_SKILL_ISOLATED_TOOLS_TOGETHER", {
          skill: skill.name, sink, sinkTools: sinkTools.join(", "), source, sourceTools: sourceTools.join(", "),
        }),
      );
    }
  }
  return problems;
}

/** Every task `index` depends on, directly or transitively, in ascending order. Safe on cycles. */
function upstreamOf(index: number, plan: Plan): number[] {
  const dependsOn = new Map(plan.tasks.map((t) => [t.index, t.dependsOn]));
  const seen = new Set<number>();
  const pending = [...(dependsOn.get(index) ?? [])];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (next === index || seen.has(next)) continue;
    seen.add(next);
    pending.push(...(dependsOn.get(next) ?? []));
  }
  return [...seen].sort((a, b) => a - b);
}

/** The `skillTools` and `generatedNames` inputs of findTaintedDependencyProblems, from step skills. */
export function dependencyInputsOf(steps: Iterable<{ name: string; tools: string[]; generated: boolean }>): {
  skillTools: Record<string, string[]>; generatedNames: Set<string>;
} {
  const list = [...steps];
  return {
    skillTools: Object.fromEntries(list.map((s) => [s.name, s.tools])),
    generatedNames: new Set(list.filter((s) => s.generated).map((s) => s.name)),
  };
}

export function findTaintedDependencyProblems(input: {
  plan: Plan; bindings: Record<number, string>;
  skillTools: Record<string, string[]>; // every bound skill's tool list, generated or not
  generatedNames: Set<string>; tools: ToolInfo[]; policy?: GeneratedSkillPolicy;
}): ErrorInfo[] {
  const { plan, bindings, skillTools, generatedNames, tools, policy } = input;
  const toolsOfTask = (index: number): string[] => {
    const skill = bindings[index];
    return skill === undefined ? [] : (skillTools[skill] ?? []);
  };
  const problems: ErrorInfo[] = [];
  for (const task of [...plan.tasks].sort((a, b) => a.index - b.index)) {
    const skill = bindings[task.index];
    if (skill === undefined || !generatedNames.has(skill)) continue;
    for (const { sink, source } of policy?.isolate ?? []) {
      if (toolsTagged(toolsOfTask(task.index), sink, tools).length === 0) continue;
      for (const upstream of upstreamOf(task.index, plan)) {
        if (toolsTagged(toolsOfTask(upstream), source, tools).length === 0) continue;
        problems.push(errorInfo("GENERATED_SKILL_TAINTED_DEPENDENCY", { index: task.index, skill, sink, upstream, source }));
      }
    }
  }
  return problems;
}
