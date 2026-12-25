import { describe, it, expect, vi } from "vitest";
import { createFetchUrlTool, isBlockedAddress, type FetchUrlDeps } from "./fetchUrl";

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

  it.each(["file:///etc/passwd", "http://localhost:3000/", "http://app.localhost/", "http://127.0.0.1/", "http://[::1]/", "not a url"])(
    "refuses %s without making a request", async (url) => {
      const fetch = vi.fn();
      expect(await run({ fetch, lookup: publicLookup }, url)).toEqual({ error: expect.any(String) });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("refuses a host name that resolves to a private address", async () => {
    const fetch = vi.fn();
    const result = await run({ fetch, lookup: async () => ["10.0.0.5"] }, "https://intranet.example.com/");
    expect(result).toEqual({ error: expect.stringContaining("内网") });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a host name when any one of its addresses is private", async () => {
    const fetch = vi.fn();
    const result = await run({ fetch, lookup: async () => ["93.184.216.34", "127.0.0.1"] }, "https://mixed.example.com/");
    expect(result).toEqual({ error: expect.stringContaining("内网") });
    expect(fetch).not.toHaveBeenCalled();
  });

  // Review Focus 2
  it("refuses a redirect to an internal address", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }));
    const result = await run({ fetch, lookup: publicLookup }, "https://jobs.example.com/1");
    expect(result).toEqual({ error: expect.stringContaining("内网") });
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
    expect(result).toEqual({ error: expect.stringContaining("重定向") });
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
      error: "页面没有可读的正文(可能需要登录,或内容由脚本渲染)。请改为直接粘贴 JD 文本。",
    });
  });

  it("gives up when the page takes longer than the time limit", async () => {
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    }));
    expect(await run({ fetch, lookup: publicLookup, timeoutMs: 5 }, "https://jobs.example.com/1")).toEqual({
      error: expect.stringContaining("超时"),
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
    "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1"])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "93.184.216.34", "2606:4700::1111"])("allows %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));
});
