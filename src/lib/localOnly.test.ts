import { describe, it, expect } from "vitest";
import { localOnlyError } from "./localOnly";

function request(headers: Record<string, string>): Request {
  return new Request("http://localhost/api/settings/llm", { headers });
}

describe("localOnlyError", () => {
  it("accepts localhost with a port", () => {
    expect(localOnlyError(request({ host: "localhost:3000" }))).toBeNull();
  });

  it("accepts the IPv4 and IPv6 loopback addresses", () => {
    expect(localOnlyError(request({ host: "127.0.0.1:3000" }))).toBeNull();
    expect(localOnlyError(request({ host: "[::1]:3000" }))).toBeNull();
  });

  it("rejects a LAN address", async () => {
    const res = localOnlyError(request({ host: "192.168.1.20:3000" }));
    expect(res?.status).toBe(403);
    expect(await res?.json()).toMatchObject({ error: { code: "LOCAL_ONLY" } });
  });

  it("rejects an arbitrary domain (DNS rebinding)", () => {
    expect(localOnlyError(request({ host: "attacker.example:3000" }))?.status).toBe(403);
  });

  it("rejects a host that only embeds localhost", () => {
    expect(localOnlyError(request({ host: "evil@localhost:3000" }))?.status).toBe(403);
    expect(localOnlyError(request({ host: "localhost.attacker.example" }))?.status).toBe(403);
  });

  it("rejects a missing Host header", () => {
    expect(localOnlyError(request({}))?.status).toBe(403);
  });

  it("rejects an Origin that does not match the Host", () => {
    expect(localOnlyError(request({ host: "localhost:3000", origin: "http://attacker.example" }))?.status).toBe(403);
  });

  it("rejects an opaque Origin", () => {
    expect(localOnlyError(request({ host: "localhost:3000", origin: "null" }))?.status).toBe(403);
  });

  it("accepts an Origin that matches the Host", () => {
    expect(localOnlyError(request({ host: "localhost:3000", origin: "http://localhost:3000" }))).toBeNull();
  });

  it("accepts a request without an Origin", () => {
    expect(localOnlyError(request({ host: "127.0.0.1:3000" }))).toBeNull();
  });
});
