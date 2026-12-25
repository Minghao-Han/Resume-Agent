import { describe, it, expect, vi } from "vitest";
import { cachedEnvFileReader, type SyncEnvFs } from "./envFileReader";

function fakeFs(initial: string | null) {
  const state = { content: initial, ino: 1, mtimeMs: 100 };
  const readFileSync = vi.fn(() => state.content ?? "");
  const fs: SyncEnvFs = {
    statSync() {
      if (state.content === null) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return { ino: state.ino, mtimeMs: state.mtimeMs, size: state.content.length };
    },
    readFileSync,
  };
  return { fs, state, readFileSync };
}

describe("cachedEnvFileReader", () => {
  it("parses the file", () => {
    const { fs } = fakeFs("TURSO_DATABASE_URL='libsql://a.turso.io'\n");
    expect(cachedEnvFileReader("/d/.env", fs)()).toEqual({ TURSO_DATABASE_URL: "libsql://a.turso.io" });
  });

  it("returns null when the file is missing", () => {
    expect(cachedEnvFileReader("/d/.env", fakeFs(null).fs)()).toBeNull();
  });

  it("does not read the file again while it is unchanged", () => {
    const { fs, readFileSync } = fakeFs("A=1\n");
    const read = cachedEnvFileReader("/d/.env", fs);
    read();
    read();
    expect(readFileSync).toHaveBeenCalledTimes(1);
  });

  it("reads the new content after an atomic replace", () => {
    const { fs, state } = fakeFs("A=1\n");
    const read = cachedEnvFileReader("/d/.env", fs);
    read();
    Object.assign(state, { content: "A=2\n", ino: 2 });
    expect(read()).toEqual({ A: "2" });
  });

  it("rethrows an error other than a missing file", () => {
    const fs: SyncEnvFs = { statSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); }, readFileSync: vi.fn() };
    expect(() => cachedEnvFileReader("/d/.env", fs)()).toThrow("denied");
  });
});
