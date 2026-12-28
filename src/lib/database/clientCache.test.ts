import { describe, it, expect, vi } from "vitest";
import type { DatabaseSelection } from "./core.mjs";
import { ClientCache, type CacheState } from "./clientCache";

const local: DatabaseSelection = { kind: "local", url: "file:./dev.db" };
const turso: DatabaseSelection = { kind: "turso", url: "libsql://a.turso.io", authToken: "token-one" };

function setup(initial: DatabaseSelection) {
  let selection = initial;
  let made = 0;
  const create = vi.fn((s: Exclude<DatabaseSelection, { kind: "invalid" }>) => ({ id: ++made, kind: s.kind }));
  const dispose = vi.fn();
  const holder: { state: CacheState<{ id: number; kind: string }> } = { state: null };
  const cache = new ClientCache({ select: () => selection, create, dispose }, holder);
  return { cache, create, dispose, holder, set: (next: DatabaseSelection) => { selection = next; } };
}

describe("ClientCache", () => {
  it("reuses the client while the configuration is unchanged", () => {
    const { cache, create } = setup(local);
    cache.current();
    cache.current();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("builds a Turso client when the configuration switches to Turso", () => {
    const { cache, set } = setup(local);
    cache.current();
    set(turso);
    expect(cache.current()).toEqual({ id: 2, kind: "turso" });
  });

  it("disposes the old client after switching", () => {
    const { cache, dispose, set } = setup(local);
    const first = cache.current();
    set(turso);
    cache.current();
    expect(dispose).toHaveBeenCalledWith(first);
  });

  it("rebuilds when only the token changes", () => {
    const { cache, create, set } = setup(turso);
    cache.current();
    set({ ...turso, authToken: "token-two" });
    cache.current();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("goes back to a local client when the Turso URL is cleared", () => {
    const { cache, set } = setup(turso);
    cache.current();
    set(local);
    expect(cache.current().kind).toBe("local");
  });

  it("throws a coded error for an unusable URL and keeps the old client", () => {
    const { cache, dispose, set } = setup(local);
    cache.current();
    set({ kind: "invalid", code: "TURSO_URL_SCHEME", error: "The database URL must start with libsql://, https:// or wss://." });
    expect(() => cache.current()).toThrow(expect.objectContaining({
      info: { code: "DATABASE_CONFIG_INVALID", causes: [{ code: "TURSO_URL_SCHEME" }] },
    }));
    expect(dispose).not.toHaveBeenCalled();
  });

  it("picks up a client already in the holder (a dev hot-reload)", () => {
    const first = setup(local);
    const reused = first.cache.current();
    const second = new ClientCache({ select: () => local, create: vi.fn(), dispose: vi.fn() }, first.holder);
    expect(second.current()).toBe(reused);
  });
});
