import { describe, it, expect, vi } from "vitest";
import { MigrationError } from "@/lib/database/core.mjs";
import { DatabaseActionError } from "@/lib/database/remote";
import {
  handleCopyDatabase, handleGetDatabaseSettings, handleMigrateDatabase, handlePutDatabaseSettings, handleTestDatabase,
  type DatabaseServices,
} from "./databaseHandlers";
import type { DatabaseSettingsView } from "./databaseSettings";

const TOKEN = "eyJturso.secret-token-7788";
const URL_ = "libsql://db-me.turso.io";

function request(method: string, body: unknown = {}, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/settings/database", {
    method,
    headers: { "content-type": "application/json", host: "localhost:3000", ...headers },
    body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}
const lan = (method: string) => request(method, {}, { host: "192.168.1.20:3000" });

const view: DatabaseSettingsView = {
  tursoUrl: URL_, authTokenSet: true, authTokenLast4: "7788", active: "turso", localUrl: "file:./dev.db", configError: null,
};

function store(source: Record<string, string> = { TURSO_DATABASE_URL: URL_, TURSO_AUTH_TOKEN: TOKEN }) {
  return { view: vi.fn(async () => view), save: vi.fn(async () => view), source: vi.fn(async () => source) };
}

function services(overrides: Partial<DatabaseServices> = {}): DatabaseServices {
  return {
    status: vi.fn(async () => ({ tables: [{ name: "Experience", rows: 7 }], migrationsTable: true, pending: [], failed: [] })),
    migrate: vi.fn(async () => ({ applied: ["1_a"], alreadyApplied: [], checksumMismatch: [] })),
    copy: vi.fn(async () => [{ name: "Experience", rows: 7 }]),
    ...overrides,
  };
}

describe("handleGetDatabaseSettings", () => {
  it("returns the view", async () => {
    expect(await (await handleGetDatabaseSettings(request("GET"), store())).json()).toEqual(view);
  });

  it("refuses a request from another machine", async () => {
    const s = store();
    expect((await handleGetDatabaseSettings(lan("GET"), s)).status).toBe(403);
    expect(s.view).not.toHaveBeenCalled();
  });
});

describe("handlePutDatabaseSettings", () => {
  it("refuses a request from another machine without saving", async () => {
    const s = store();
    expect((await handlePutDatabaseSettings(lan("PUT"), s)).status).toBe(403);
    expect(s.save).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON by content type", async () => {
    expect((await handlePutDatabaseSettings(request("PUT", {}, { "content-type": "text/plain" }), store())).status).toBe(415);
  });

  it("explains a refused URL without echoing it", async () => {
    const res = await handlePutDatabaseSettings(request("PUT", { tursoUrl: "http://leak.example", authToken: TOKEN }), store());
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(JSON.parse(text)).toMatchObject({ error: { code: "TURSO_URL_INVALID" }, issues: ["tursoUrl"] });
    expect(text).not.toContain("leak.example");
  });

  it("lists only field names for a bad token and never echoes it", async () => {
    const res = await handlePutDatabaseSettings(request("PUT", { tursoUrl: URL_, authToken: `${TOKEN} x` }), store());
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ error: { code: "INVALID_REQUEST" }, issues: ["authToken"] });
    expect(text).not.toContain("secret-token");
  });

  it("requires the token again when the URL changes", async () => {
    const s = store();
    const res = await handlePutDatabaseSettings(request("PUT", { tursoUrl: "libsql://other.turso.io", authToken: "" }), s);
    const body = await res.json();
    expect({ status: res.status, error: body.error, issues: body.issues })
      .toEqual({ status: 400, error: { code: "TURSO_TOKEN_REQUIRED" }, issues: ["authToken"] });
    expect(s.save).not.toHaveBeenCalled();
  });

  it("clears the URL without asking for the token", async () => {
    const s = store();
    expect((await handlePutDatabaseSettings(request("PUT", { tursoUrl: "", authToken: "" }), s)).status).toBe(200);
  });

  it("saves a valid body", async () => {
    const s = store();
    await handlePutDatabaseSettings(request("PUT", { tursoUrl: URL_, authToken: "" }), s);
    expect(s.save).toHaveBeenCalledWith({ tursoUrl: URL_, authToken: "" });
  });

  it("masks the submitted token in a save error", async () => {
    const s = { ...store(), save: vi.fn(async () => { throw new Error(`cannot write ${TOKEN}`); }) };
    const res = await handlePutDatabaseSettings(request("PUT", { tursoUrl: URL_, authToken: TOKEN }), s);
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text).error).toEqual({ code: "INTERNAL_ERROR", params: { detail: "cannot write ***" } });
  });
});

describe("handleTestDatabase", () => {
  it("refuses a request from another machine without connecting", async () => {
    const svc = services();
    expect((await handleTestDatabase(lan("POST"), store(), svc)).status).toBe(403);
    expect(svc.status).not.toHaveBeenCalled();
  });

  it("rejects a non-empty body", async () => {
    expect((await handleTestDatabase(request("POST", { url: "x" }), store(), services())).status).toBe(400);
  });

  it("reports tables and pending migrations of the saved database", async () => {
    const res = await handleTestDatabase(request("POST"), store(), services());
    expect(await res.json()).toEqual({ ok: true, tables: [{ name: "Experience", rows: 7 }], migrationsTable: true, pending: [], failed: [] });
  });

  it("connects with the saved URL and token", async () => {
    const svc = services();
    await handleTestDatabase(request("POST"), store(), svc);
    expect(svc.status).toHaveBeenCalledWith({ url: URL_, authToken: TOKEN });
  });

  it("says so when no Turso URL is saved", async () => {
    const res = await handleTestDatabase(request("POST"), store({}), services());
    expect({ status: res.status, error: (await res.json()).error }).toEqual({ status: 400, error: { code: "TURSO_NOT_CONFIGURED" } });
  });

  it("names the problem of an unusable saved URL", async () => {
    const res = await handleTestDatabase(request("POST"), store({ TURSO_DATABASE_URL: "http://db.turso.io" }), services());
    expect({ status: res.status, error: (await res.json()).error }).toEqual({ status: 400, error: { code: "TURSO_URL_SCHEME" } });
  });

  it("reports a connection failure with the token masked", async () => {
    const svc = services({ status: vi.fn(async () => { throw new Error(`401 for token ${TOKEN}`); }) });
    const body = await (await handleTestDatabase(request("POST"), store(), svc)).json();
    expect(body).toEqual({ ok: false, error: { code: "DATABASE_CONNECTION_FAILED", params: { detail: "401 for token ***" } } });
  });

  it("gives up after the timeout", async () => {
    const svc = services({ status: () => new Promise(() => {}) });
    const body = await (await handleTestDatabase(request("POST"), store(), svc, 5)).json();
    expect(body).toEqual({ ok: false, error: { code: "DATABASE_TEST_TIMEOUT" } });
  });
});

describe("handleMigrateDatabase", () => {
  it("returns what was applied", async () => {
    const body = await (await handleMigrateDatabase(request("POST"), store(), services())).json();
    expect(body).toEqual({ applied: ["1_a"], alreadyApplied: [], checksumMismatch: [] });
  });

  it("answers a stopped migration with 409, its reason and what was applied before", async () => {
    const params = { name: "2_b", applied: "1_a", detail: `no such table for ${TOKEN}` };
    const svc = services({ migrate: vi.fn(async () => { throw new MigrationError("MIGRATION_APPLY_FAILED_AFTER", params, "Migration 2_b failed.", ["1_a"]); }) });
    const res = await handleMigrateDatabase(request("POST"), store(), svc);
    expect({ status: res.status, body: await res.json() }).toMatchObject({
      status: 409,
      body: { error: { code: "MIGRATION_APPLY_FAILED_AFTER", params: { ...params, detail: "no such table for ***" } }, applied: ["1_a"] },
    });
  });

  it("masks the token in any other error", async () => {
    const svc = services({ migrate: vi.fn(async () => { throw new Error(`bad ${TOKEN}`); }) });
    const res = await handleMigrateDatabase(request("POST"), store(), svc);
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    expect({ status: res.status, error: JSON.parse(text).error })
      .toEqual({ status: 500, error: { code: "DATABASE_ACTION_FAILED", params: { detail: "bad ***" } } });
  });

  it("refuses a request from another machine", async () => {
    const svc = services();
    expect((await handleMigrateDatabase(lan("POST"), store(), svc)).status).toBe(403);
    expect(svc.migrate).not.toHaveBeenCalled();
  });
});

describe("handleCopyDatabase", () => {
  it("returns the per-table counts", async () => {
    expect(await (await handleCopyDatabase(request("POST"), store(), services())).json()).toEqual({ tables: [{ name: "Experience", rows: 7 }] });
  });

  it("answers a refusal with 409 and its error code", async () => {
    const svc = services({ copy: vi.fn(async () => { throw new DatabaseActionError("REMOTE_NOT_EMPTY", { tables: "Skill" }); }) });
    const res = await handleCopyDatabase(request("POST"), store(), svc);
    expect({ status: res.status, error: (await res.json()).error })
      .toEqual({ status: 409, error: { code: "REMOTE_NOT_EMPTY", params: { tables: "Skill" } } });
  });

  it("answers a driver error with 500 and the token masked", async () => {
    const svc = services({ copy: vi.fn(async () => { throw new Error(`refused ${TOKEN}`); }) });
    const res = await handleCopyDatabase(request("POST"), store(), svc);
    expect({ status: res.status, error: (await res.json()).error })
      .toEqual({ status: 500, error: { code: "DATABASE_ACTION_FAILED", params: { detail: "refused ***" } } });
  });

  it("refuses when the saved URL is unusable", async () => {
    const res = await handleCopyDatabase(request("POST"), store({ TURSO_DATABASE_URL: "http://db.turso.io" }), services());
    expect(res.status).toBe(400);
  });

  it("refuses a request from another machine", async () => {
    const svc = services();
    expect((await handleCopyDatabase(lan("POST"), store(), svc)).status).toBe(403);
    expect(svc.copy).not.toHaveBeenCalled();
  });
});
