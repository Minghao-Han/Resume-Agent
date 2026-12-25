import { describe, expect, it, vi } from "vitest";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: vi.fn(),
  tool: vi.fn(),
  createSdkMcpServer: vi.fn(),
}));

import { findHighlightsCall } from "./starq";

const NAME = "mcp__starq__submit_highlights";
const highlight = { title: "RTOS kernel", resumeBullet: "Built a kernel", tags: ["embedded"], skills: ["C"] };

describe("findHighlightsCall", () => {
  it("uses the retried call when the first submission was malformed", () => {
    const result = findHighlightsCall([
      { name: NAME, input: { highlights: { 0: highlight } } },
      { name: NAME, input: { highlights: [highlight] } },
    ]);
    expect(result?.map((h) => h.title)).toEqual(["RTOS kernel"]);
  });

  it("uses the latest submission when there are several valid ones", () => {
    const result = findHighlightsCall([
      { name: NAME, input: { highlights: [{ ...highlight, title: "old" }] } },
      { name: NAME, input: { highlights: [{ ...highlight, title: "new" }] } },
    ]);
    expect(result?.map((h) => h.title)).toEqual(["new"]);
  });

  it("returns null when no submission carries a list", () => {
    expect(findHighlightsCall([{ name: NAME, input: { highlights: {} } }])).toBeNull();
  });
});
