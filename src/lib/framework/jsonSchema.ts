import { z } from "zod";
import type { JsonSchema } from "./types";

export class InvalidSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSchemaError";
  }
}

export function toJsonSchema(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema) as JsonSchema;
}

export function validatorFromJsonSchema(schema: JsonSchema): z.ZodType {
  try {
    return z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new InvalidSchemaError(`Invalid JSON Schema: ${reason}`);
  }
}
