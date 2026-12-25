import { describe, it, expect } from "vitest";
import { createSseParser } from "./sseClient";

describe("createSseParser", () => {
  it("parses frames split across chunks", () => {
    const parser = createSseParser();
    expect(parser.feed('event: PLAN_READY\ndata: {"a"')).toEqual([]);
    expect(parser.feed(':1}\n\nevent: X\ndata: {}\n\n')).toEqual([
      { event: "PLAN_READY", data: '{"a":1}' }, { event: "X", data: "{}" },
    ]);
  });

  it("accepts CRLF line endings and ignores comment lines", () => {
    expect(createSseParser().feed(": ping\r\nevent: X\r\ndata: 1\r\n\r\n")).toEqual([{ event: "X", data: "1" }]);
  });

  it("joins several data lines of one frame with a newline", () => {
    expect(createSseParser().feed("event: X\ndata: a\ndata: b\n\n")).toEqual([{ event: "X", data: "a\nb" }]);
  });

  it("emits nothing for a heartbeat-only frame", () => {
    expect(createSseParser().feed(": heartbeat\n\n")).toEqual([]);
  });

  it("names a frame without an event line \"message\"", () => {
    expect(createSseParser().feed("data: 1\n\n")).toEqual([{ event: "message", data: "1" }]);
  });
});
