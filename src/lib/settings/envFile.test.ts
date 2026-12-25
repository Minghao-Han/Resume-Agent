import { describe, it, expect } from "vitest";
import { parseEnv, updateEnv } from "./envFile";

describe("updateEnv", () => {
  it("replaces existing keys in place and keeps every other line", () => {
    const before = '# local\nDATABASE_URL="file:./dev.db"\nLLM_MODEL_FAST=old\n';
    expect(updateEnv(before, { LLM_MODEL_FAST: "new-fast", LLM_API_KEY: "sk-1" })).toBe(
      "# local\nDATABASE_URL=\"file:./dev.db\"\nLLM_MODEL_FAST='new-fast'\nLLM_API_KEY='sk-1'\n",
    );
  });

  it("round-trips written values through parseEnv", () => {
    const content = updateEnv("", { LLM_BASE_URL: "https://api.example.com/v1#x", LLM_MODEL_FAST: "" });
    expect(parseEnv(content)).toEqual({ LLM_BASE_URL: "https://api.example.com/v1#x", LLM_MODEL_FAST: "" });
  });

  it("keeps one line when a key was defined twice", () => {
    expect(updateEnv("A=1\nA=2\n", { A: "3" })).toBe("A='3'\n");
  });
});
