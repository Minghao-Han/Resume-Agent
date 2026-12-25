// Browser-safe parser for a text/event-stream body. Fed decoded text, it returns the completed frames.

export type SseFrame = { event: string; data: string };

/** Keeps the unfinished tail between calls; a frame ends at a blank line. Comment lines (":") are ignored. */
export function createSseParser(): { feed(chunk: string): SseFrame[] } {
  let buffer = "";
  let event = "";
  let data: string[] = [];

  function endFrame(frames: SseFrame[]): void {
    // A frame with no data lines (e.g. a heartbeat comment) dispatches nothing.
    if (data.length > 0) frames.push({ event: event || "message", data: data.join("\n") });
    event = "";
    data = [];
  }

  function readLine(line: string, frames: SseFrame[]): void {
    if (line === "") return endFrame(frames);
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }

  return {
    feed(chunk) {
      buffer += chunk;
      const frames: SseFrame[] = [];
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        readLine(line.endsWith("\r") ? line.slice(0, -1) : line, frames);
        newline = buffer.indexOf("\n");
      }
      return frames;
    },
  };
}
