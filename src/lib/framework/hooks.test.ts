import { describe, it, expect } from "vitest";
import { HookChain, SUBMIT_RESULT, truncateHook, whitelistHook, type ToolCall, type ToolHook } from "./hooks";

const ctx = { runId: "r", taskIndex: 1, input: null };
const call = (name: string): ToolCall => ({ id: "c1", name, args: {} });

describe("whitelistHook", () => {
  it("denies a tool that is not on the whitelist", () => {
    const chain = new HookChain([whitelistHook(["echo"])]);
    expect(chain.before(call("update_db"), ctx)).toEqual({ allow: false, reason: expect.stringContaining("update_db") });
  });

  it("allows a whitelisted tool", () => {
    expect(new HookChain([whitelistHook(["echo"])]).before(call("echo"), ctx)).toEqual({ allow: true });
  });

  it("always allows submit_result", () => {
    expect(new HookChain([whitelistHook([])]).before(call(SUBMIT_RESULT), ctx)).toEqual({ allow: true });
  });
});

describe("truncateHook", () => {
  it("truncates an oversized result and says so", () => {
    const result = new HookChain([truncateHook(10)]).after(call("echo"), "x".repeat(50), ctx);
    expect(String(result).startsWith("x".repeat(10))).toBe(true);
    expect(String(result)).toContain("[Truncated");
  });

  it("returns a small result unchanged, keeping its type", () => {
    const obj = { a: 1 };
    expect(new HookChain([truncateHook(100)]).after(call("echo"), obj, ctx)).toBe(obj);
  });

  it("measures non-string results by JSON length", () => {
    const result = new HookChain([truncateHook(10)]).after(call("echo"), { a: "y".repeat(50) }, ctx);
    expect(typeof result).toBe("string");
    expect(String(result)).toContain("[Truncated");
  });
});

describe("HookChain", () => {
  it("first denial wins and later hooks are not consulted", () => {
    let called = false;
    const late: ToolHook = { name: "late", before: () => { called = true; return { allow: true }; } };
    const a: ToolHook = { name: "a", before: () => ({ allow: false, reason: "first" }) };
    const b: ToolHook = { name: "b", before: () => ({ allow: false, reason: "second" }) };
    expect(new HookChain([a, b, late]).before(call("x"), ctx)).toEqual({ allow: false, reason: "first" });
    expect(called).toBe(false);
  });

  it("applies after hooks in order", () => {
    const add = (s: string): ToolHook => ({ name: s, after: (_c, r) => `${String(r)}${s}` });
    expect(new HookChain([add("1"), add("2")]).after(call("x"), "", ctx)).toBe("12");
  });
});
