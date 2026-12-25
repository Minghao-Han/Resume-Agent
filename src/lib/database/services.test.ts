import { describe, it, expect, vi, type Mock } from "vitest";
import type { SqlExecutor } from "./core.mjs";
import { createDatabaseServices } from "./services";

function failingDb(): SqlExecutor & { close: Mock<() => void> } {
  return {
    query: vi.fn(async () => { throw new Error("unreachable"); }),
    migrate: vi.fn(),
    transaction: vi.fn(),
    close: vi.fn<() => void>(),
  };
}

const target = { url: "libsql://db.turso.io", authToken: "t" };

describe("createDatabaseServices", () => {
  it("closes the remote connection when the status check fails", async () => {
    const remote = failingDb();
    const services = createDatabaseServices({ openRemote: () => remote, openLocal: vi.fn(), migrations: () => [] });
    await services.status(target).catch(() => {});
    expect(remote.close).toHaveBeenCalledTimes(1);
  });

  it("does not open the local file for the status check", async () => {
    const openLocal = vi.fn();
    const services = createDatabaseServices({ openRemote: failingDb, openLocal, migrations: () => [] });
    await services.status(target).catch(() => {});
    expect(openLocal).not.toHaveBeenCalled();
  });

  it("closes both connections when the copy fails", async () => {
    const remote = failingDb();
    const local = failingDb();
    const services = createDatabaseServices({ openRemote: () => remote, openLocal: () => local, migrations: () => [] });
    await services.copy(target).catch(() => {});
    expect([remote.close.mock.calls.length, local.close.mock.calls.length]).toEqual([1, 1]);
  });
});
