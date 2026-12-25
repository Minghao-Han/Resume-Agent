import type { ToolContext } from "./tool";

export const SUBMIT_RESULT = "submit_result";
export const MAX_TOOL_RESULT_CHARS = 20000;

export type ToolCall = { id: string; name: string; args: unknown };
export type HookDecision = { allow: true } | { allow: false; reason: string };

// Hooks are synchronous and must not publish events.
export interface ToolHook {
  name: string;
  before?(call: ToolCall, ctx: ToolContext): HookDecision;
  after?(call: ToolCall, result: unknown, ctx: ToolContext): unknown;
}

export class HookChain {
  constructor(private readonly hooks: ToolHook[]) {}

  // First denial wins.
  before(call: ToolCall, ctx: ToolContext): HookDecision {
    for (const hook of this.hooks) {
      const decision = hook.before?.(call, ctx);
      if (decision && !decision.allow) return decision;
    }
    return { allow: true };
  }

  // Applied in order, each hook receives the previous hook's output.
  after(call: ToolCall, result: unknown, ctx: ToolContext): unknown {
    let current = result;
    for (const hook of this.hooks) {
      if (hook.after) current = hook.after(call, current, ctx);
    }
    return current;
  }
}

export function whitelistHook(allowed: string[]): ToolHook {
  const set = new Set(allowed);
  return {
    name: "whitelist",
    before(call) {
      if (call.name === SUBMIT_RESULT || set.has(call.name)) return { allow: true };
      return { allow: false, reason: `Tool ${call.name} is not among the tools available in this step.` };
    },
  };
}

export function truncateHook(maxChars: number = MAX_TOOL_RESULT_CHARS): ToolHook {
  return {
    name: "truncate",
    after(_call, result) {
      const text = typeof result === "string" ? result : (JSON.stringify(result) ?? "");
      if (text.length <= maxChars) return result;
      return `${text.slice(0, maxChars)}\n[Truncated; the original is ${text.length} characters long]`;
    },
  };
}
