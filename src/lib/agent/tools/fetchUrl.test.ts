import { describe, it, expect, vi } from "vitest";
import { createFetchUrlTool, FETCH_MAX_BYTES, htmlToText, isBlockedAddress, type FetchUrlDeps } from "./fetchUrl";

const ctx = { runId: "r", taskIndex: 1, input: {} };

function html(body: BodyInit | null, init?: ResponseInit): Response {
  return new Response(body, { headers: { "content-type": "text/html" }, ...init });
}

const publicLookup = async () => ["93.184.216.34"];

function run(deps: FetchUrlDeps, url: string) {
  return createFetchUrlTool(deps).execute({ url }, ctx) as Promise<Record<string, unknown>>;
}

describe("fetch_url tool", () => {
  it("is a read-only tool tagged as network", () => {
    const tool = createFetchUrlTool({ fetch: vi.fn(), lookup: publicLookup });
    expect(tool).toMatchObject({ name: "fetch_url", access: "read", tags: ["network"] });
  });

  it("returns the page as plain text without scripts or tags", async () => {
    const fetch = vi.fn().mockResolvedValue(html("<html><script>x()</script><h1>Backend&nbsp;Engineer</h1><p>Go &amp; SQL</p></html>"));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({
      url: "https://jobs.example.com/1", text: "Backend Engineer\nGo & SQL", truncated: false,
    });
  });

  it("truncates long pages to 20000 characters", async () => {
    const fetch = vi.fn().mockResolvedValue(html(`<p>${"a".repeat(30000)}</p>`));
    const result = await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1");
    expect(result).toMatchObject({ truncated: true });
    expect("text" in result && (result.text as string).length).toBe(20000);
  });

  it.each(["file:///etc/passwd", "http://localhost:3000/", "http://app.localhost/", "http://127.0.0.1/", "http://[::1]/", "http://2130706433/", "http://[::ffff:7f00:1]/",
    "http://foo.localhost../", "not a url"])(
    "refuses %s without making a request", async (url) => {
      const fetch = vi.fn();
      expect(await run({ fetch, lookup: publicLookup }, url)).toEqual({ error: expect.any(String) });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("refuses a host name that resolves to a private address", async () => {
    const fetch = vi.fn();
    const result = await run({ fetch, lookup: async () => ["10.0.0.5"] }, "https://intranet.example.com/");
    expect(result).toEqual({ error: expect.stringContaining("private-network") });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a host name when any one of its addresses is private", async () => {
    const fetch = vi.fn();
    const result = await run({ fetch, lookup: async () => ["93.184.216.34", "127.0.0.1"] }, "https://mixed.example.com/");
    expect(result).toEqual({ error: expect.stringContaining("private-network") });
    expect(fetch).not.toHaveBeenCalled();
  });

  // Review Focus 2
  it("refuses a redirect to an internal address", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }));
    const result = await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1");
    expect(result).toEqual({ error: expect.stringContaining("private-network") });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a file: address", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "file:///etc/passwd" } }));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({ error: expect.stringContaining("http") });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports a redirect without a target address as an error", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 302 }));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({ error: expect.stringContaining("302") });
  });

  it("returns a failing name lookup as an error without making a request", async () => {
    const fetch = vi.fn();
    const lookup = async () => { throw new Error("ENOTFOUND"); };
    expect(await run({ fetch, lookup }, "https://nowhere.example.com/")).toEqual({ error: expect.stringContaining("ENOTFOUND") });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a name that resolves to no address", async () => {
    const fetch = vi.fn();
    expect(await run({ fetch, lookup: async () => [] }, "https://empty.example.com/")).toEqual({ error: expect.stringContaining("Could not resolve") });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops reading a body larger than the byte limit and reports it as truncated", async () => {
    const chunk = new TextEncoder().encode(" ".repeat(100_000));
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("<p>hello</p>")); },
      pull(controller) {
        if (pulled >= 5 * FETCH_MAX_BYTES) return controller.close();
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const fetch = vi.fn().mockResolvedValue(html(body));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({
      url: "https://jobs.example.com/1", text: "hello", truncated: true,
    });
    expect(pulled).toBeLessThan(FETCH_MAX_BYTES + 3 * chunk.length);
  });

  it("preserves the rate limit status for the generation page", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("follows a relative redirect and reports the final address", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/jobs/2" } }))
      .mockResolvedValueOnce(html("<p>Final</p>"));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({
      url: "https://jobs.example.com/jobs/2", text: "Final", truncated: false,
    });
  });

  it("stops after too many redirects", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(null, { status: 302, headers: { location: "/again" } }));
    const result = await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1");
    expect(result).toEqual({ error: expect.stringContaining("redirects") });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it("refuses a response that is not a web page", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("%PDF", { headers: { "content-type": "application/pdf" } }));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1.pdf")).toEqual({ error: expect.any(String) });
  });

  // Review Focus 1
  it("reports a page with no readable text as an error", async () => {
    const fetch = vi.fn().mockResolvedValue(html('<html><div id="root"></div><script src="app.js"></script></html>'));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({
      error: "The page has no readable body text (it may require a login, or its content is rendered by scripts). Paste the JD text directly instead.",
    });
  });

  it("gives up when the page takes longer than the time limit", async () => {
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    }));
    expect(await run({ fetch, lookup: publicLookup, timeoutMs: 5 }, "https://jobs.example.com/1")).toEqual({
      error: expect.stringContaining("timed out"),
    });
  });

  it("returns network failures as an error result instead of throwing", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    expect(await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1")).toEqual({
      error: expect.stringContaining("ECONNRESET"),
    });
  });
});

describe("isBlockedAddress", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1",
    "::ffff:0:127.0.0.1", "64:ff9b:1::a00:1", "2001::1", "2001:db8::1"])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "93.184.216.34", "2606:4700::1111"])("allows %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe("htmlToText on hostile input", () => {
  it.each([
    ["< x 200000", "<".repeat(200_000)],
    ["unclosed <script x 100000", "<script".repeat(100_000)],
    ["<p  x 200000", "<p ".repeat(200_000)],
    ["<script> x 100000 without a closing tag", "<script>".repeat(100_000)],
    ["& x 200000", "&".repeat(200_000)],
    ["<!-- x 200000", "<!--".repeat(200_000)],
  ])("handles %s in linear time", (_label, input) => {
    const started = performance.now();
    htmlToText(input);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
