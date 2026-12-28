import { describe, it, expect } from "vitest";
import { z } from "zod";
import { defineTool, ToolRegistry } from "./tool";
import { validatorFromJsonSchema } from "./jsonSchema";

const echo = defineTool({
  name: "echo",
  description: "Echo text",
  access: "read",
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => text,
});

describe("ToolRegistry", () => {
  it("returns specs with JSON Schema parameters for the requested tools", () => {
    const registry = new ToolRegistry();
    registry.register(echo);
    const [spec] = registry.specs(["echo", "missing"]);
    expect(spec.name).toBe("echo");
    expect(spec.parameters).toMatchObject({ type: "object", required: ["text"] });
  });

  it("rejects a duplicate tool name", () => {
    const registry = new ToolRegistry();
    registry.register(echo);
    expect(() => registry.register(echo)).toThrow(
      expect.objectContaining({ info: { code: "TOOL_NAME_DUPLICATED", params: { tool: "echo" } } }),
    );
  });
});

describe("validatorFromJsonSchema", () => {
  it("builds a validator from a JSON Schema", () => {
    const validator = validatorFromJsonSchema({
      type: "object",
      properties: { n: { type: "number" } },
      required: ["n"],
    });
    expect(validator.safeParse({ n: 1 }).success).toBe(true);
    expect(validator.safeParse({ n: "1" }).success).toBe(false);
  });
});
