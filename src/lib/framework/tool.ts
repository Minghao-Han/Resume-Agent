import type { z } from "zod";
import { AppError } from "../errors";
import { toJsonSchema } from "./jsonSchema";
import type { LlmToolSpec } from "./types";

/** Ends the current task when a tool or submission cannot proceed. */
export class TaskFailure extends AppError {}

export type ToolAccess = "read" | "write";
export type ToolContext = { runId: string; taskIndex: number; skillName?: string; input: unknown };

export interface Tool<I = unknown> {
  name: string;
  description: string;
  inputSchema: z.ZodType<I>;
  access: ToolAccess;
  /** Opaque labels supplied by the application, matched by a GeneratedSkillPolicy. */
  tags?: string[];
  execute(args: I, ctx: ToolContext): Promise<unknown>;
}

export function defineTool<I>(tool: Tool<I>): Tool<I> {
  return tool;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tools of differing arg types share one registry
  register(tool: Tool<any>): void {
    if (this.tools.has(tool.name)) {
      throw new AppError("TOOL_NAME_DUPLICATED", { tool: tool.name });
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  specs(names: string[]): LlmToolSpec[] {
    const specs: LlmToolSpec[] = [];
    for (const name of names) {
      const tool = this.tools.get(name);
      if (!tool) continue;
      specs.push({
        name: tool.name,
        description: tool.description,
        parameters: toJsonSchema(tool.inputSchema),
      });
    }
    return specs;
  }
}
