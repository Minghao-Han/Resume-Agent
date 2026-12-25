import { describe, it, expect, vi } from "vitest";
import { EventBus, type AgentEvent, type AgentEventInput, type AgentEventType } from "./events";
import { jsonlSubscriber } from "./subscribers";

const input = (type: AgentEventType, runId = "r1"): AgentEventInput => ({ type, runId, data: {} });

describe("EventBus", () => {
  it("delivers events in order with a per-run sequence", async () => {
    const bus = new EventBus({ capacity: 10 });
    const seen: AgentEvent[] = [];
    bus.subscribe({ name: "a", handle: (e) => { seen.push(e); } });
    bus.publish(input("RUN_STARTED"));
    bus.publish(input("RUN_STARTED", "r2"));
    bus.publish(input("RUN_COMPLETED"));
    await bus.flush();
    expect(seen.map((e) => [e.runId, e.seq])).toEqual([["r1", 1], ["r2", 1], ["r1", 2]]);
  });

  // Review Focus 4
  it("isolates a throwing subscriber from the others", async () => {
    const warn = vi.fn();
    const bus = new EventBus({ capacity: 10, warn });
    const seen: string[] = [];
    bus.subscribe({ name: "bad", handle: () => { throw new Error("boom"); } });
    bus.subscribe({ name: "good", handle: (e) => { seen.push(e.type); } });
    bus.publish(input("RUN_STARTED"));
    await bus.flush();
    expect(seen).toEqual(["RUN_STARTED"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("bad"));
  });

  // Review Focus 4
  it("does not wait for a slow subscriber when publishing", () => {
    const bus = new EventBus({ capacity: 10 });
    bus.subscribe({ name: "slow", handle: () => new Promise(() => {}) });
    expect(() => bus.publish(input("RUN_STARTED"))).not.toThrow(); // returns synchronously
  });

  it("drops droppable events when a queue is full but keeps critical ones", async () => {
    const bus = new EventBus({ capacity: 1 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen: string[] = [];
    bus.subscribe({ name: "s", handle: async (e) => { await gate; seen.push(e.type); } });
    bus.publish(input("TASK_STARTED"));   // being handled
    bus.publish(input("TOOL_INVOKED"));   // fills the queue
    bus.publish(input("AGENT_THINKING")); // dropped
    bus.publish(input("TASK_COMPLETED")); // kept although full
    release();
    await bus.flush();
    expect(seen).toEqual(["TASK_STARTED", "TOOL_INVOKED", "TASK_COMPLETED"]);
    expect(bus.droppedCount("s")).toBe(1);
  });
});

describe("jsonlSubscriber", () => {
  it("writes one JSON line per event to <dir>/<runId>.jsonl", async () => {
    const appendFile = vi.fn().mockResolvedValue(undefined);
    const subscriber = jsonlSubscriber("/logs", appendFile);
    await subscriber.handle({ ...input("RUN_STARTED"), seq: 1, ts: "t" });
    expect(appendFile).toHaveBeenCalledWith("/logs/r1.jsonl", expect.stringMatching(/"type":"RUN_STARTED".*\n$/));
  });
});
