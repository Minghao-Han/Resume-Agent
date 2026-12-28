import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  applyMigrations, databaseSource, isApplicationTable, MigrationError, migrationChecksum, planMigrations, readMigrationFiles,
  selectDatabase, selectionKey, splitSqlStatements, type MigrationFile, type MigrationRow, type SqlExecutor, type SqlStatement,
} from "./core.mjs";
import { englishErrorText, errorInfo } from "@/lib/errors";
import { TURSO_URL_PROBLEMS, tursoUrlProblem, type TursoUrlProblem } from "./url.mjs";

const TOKEN = "eyJ-turso-token-secret-0042";

describe("databaseSource", () => {
  it("lets a Turso key in the data-dir file win over the process environment, even when empty", () => {
    const source = databaseSource({ TURSO_DATABASE_URL: "libsql://env.turso.io" }, { TURSO_DATABASE_URL: "" });
    expect(source.TURSO_DATABASE_URL).toBe("");
  });

  it("keeps DATABASE_URL from the process environment and ignores it in the file", () => {
    const source = databaseSource({ DATABASE_URL: "file:/data/dev.db" }, { DATABASE_URL: "file:/elsewhere.db" });
    expect(source.DATABASE_URL).toBe("file:/data/dev.db");
  });

  it("uses the process environment alone when the file is missing", () => {
    expect(databaseSource({ TURSO_DATABASE_URL: "libsql://env.turso.io" }, null).TURSO_DATABASE_URL).toBe("libsql://env.turso.io");
  });
});

describe("selectDatabase", () => {
  it("selects the local file from DATABASE_URL when no Turso URL is set", () => {
    expect(selectDatabase({ DATABASE_URL: "file:/data/dev.db" })).toEqual({ kind: "local", url: "file:/data/dev.db" });
  });

  it("defaults to file:./dev.db exactly as before", () => {
    expect(selectDatabase({})).toEqual({ kind: "local", url: "file:./dev.db" });
  });

  it("keeps an empty DATABASE_URL as is, like the old `??` default", () => {
    expect(selectDatabase({ DATABASE_URL: "" })).toEqual({ kind: "local", url: "" });
  });

  it("treats a blank Turso URL as not set", () => {
    expect(selectDatabase({ TURSO_DATABASE_URL: "   ", TURSO_AUTH_TOKEN: TOKEN }).kind).toBe("local");
  });

  it("selects Turso with the trimmed URL and token", () => {
    expect(selectDatabase({ TURSO_DATABASE_URL: " libsql://db-me.turso.io ", TURSO_AUTH_TOKEN: ` ${TOKEN} ` }))
      .toEqual({ kind: "turso", url: "libsql://db-me.turso.io", authToken: TOKEN });
  });

  it("never falls back to the local file when the Turso URL is unusable", () => {
    const selection = selectDatabase({ TURSO_DATABASE_URL: "http://db.turso.io", DATABASE_URL: "file:./dev.db" });
    expect(selection.kind).toBe("invalid");
  });
});

describe("selectionKey", () => {
  it("changes when only the token changes", () => {
    const a = selectionKey({ kind: "turso", url: "libsql://a.turso.io", authToken: "one" });
    const b = selectionKey({ kind: "turso", url: "libsql://a.turso.io", authToken: "two" });
    expect(a).not.toBe(b);
  });

  it("does not contain the token", () => {
    expect(selectionKey({ kind: "turso", url: "libsql://a.turso.io", authToken: TOKEN })).not.toContain(TOKEN);
  });
});

describe("tursoUrlProblem", () => {
  it.each(["libsql://db-me.turso.io", "https://db-me.turso.io", "wss://db-me.turso.io"])("accepts %s", (url) => {
    expect(tursoUrlProblem(url)).toBeNull();
  });

  it.each(["http://db.turso.io", "ws://db.turso.io", "file:./dev.db", "postgres://db"])("refuses the scheme of %s", (url) => {
    expect(tursoUrlProblem(url)).toBe("TURSO_URL_SCHEME");
  });

  it("refuses text that is not a URL", () => {
    expect(tursoUrlProblem("db-me.turso.io")).toBe("TURSO_URL_MALFORMED");
  });

  it("refuses a token carried in the query string", () => {
    expect(tursoUrlProblem(`libsql://db.turso.io?authToken=${TOKEN}`)).toBe("TURSO_URL_EXTRAS");
  });

  it("gives the command line the same English text as the app's English messages", () => {
    for (const code of Object.keys(TURSO_URL_PROBLEMS) as TursoUrlProblem[]) {
      expect(TURSO_URL_PROBLEMS[code]).toBe(englishErrorText(errorInfo(code)));
    }
  });

  it("never repeats the URL in its message", () => {
    expect(tursoUrlProblem("http://secret-host.example")).not.toContain("secret-host");
  });
});

describe("isApplicationTable", () => {
  it("keeps the app's tables", () => {
    expect(isApplicationTable("Experience")).toBe(true);
  });

  it.each(["_prisma_migrations", "sqlite_sequence", "libsql_wasm_func_table", "_litestream_seq"])("skips %s", (name) => {
    expect(isApplicationTable(name)).toBe(false);
  });
});

describe("splitSqlStatements", () => {
  it("splits at semicolons and drops comment-only pieces", () => {
    expect(splitSqlStatements("-- CreateTable\nCREATE TABLE a (x INT);\n\n-- note\nPRAGMA foreign_keys=ON;\n"))
      .toEqual(["-- CreateTable\nCREATE TABLE a (x INT)", "-- note\nPRAGMA foreign_keys=ON"]);
  });

  it("does not split inside a string literal with an escaped quote", () => {
    expect(splitSqlStatements(`INSERT INTO t VALUES ('a;''b');SELECT 1`)).toEqual([`INSERT INTO t VALUES ('a;''b')`, "SELECT 1"]);
  });

  it("does not split inside a quoted identifier or a block comment", () => {
    expect(splitSqlStatements(`CREATE TABLE "x;y" (a /* ; */ INT)`)).toEqual([`CREATE TABLE "x;y" (a /* ; */ INT)`]);
  });

  it("keeps a last statement without a semicolon", () => {
    expect(splitSqlStatements("SELECT 1")).toEqual(["SELECT 1"]);
  });
});

describe("migrationChecksum", () => {
  it("is the sha256 hex of the file's bytes, as Prisma records it", () => {
    const bytes = new TextEncoder().encode("-- CreateTable\r\nCREATE TABLE a (x INT);\n");
    expect(migrationChecksum(bytes)).toBe(createHash("sha256").update(bytes).digest("hex"));
  });
});

describe("readMigrationFiles", () => {
  const entry = (name: string, dir = true) => ({ name, isDirectory: () => dir });

  it("reads migration folders in name order and skips files", () => {
    const fs = {
      readdirSync: () => [entry("2_b"), entry("migration_lock.toml", false), entry("1_a")],
      readFileSync: (path: string) => new TextEncoder().encode(`-- ${path}`),
    };
    expect(readMigrationFiles("/m", fs).map((file) => file.name)).toEqual(["1_a", "2_b"]);
  });

  it("computes each checksum from the bytes read", () => {
    const bytes = new TextEncoder().encode("CREATE TABLE a (x INT);");
    const fs = { readdirSync: () => [entry("1_a")], readFileSync: () => bytes };
    expect(readMigrationFiles("/m", fs)[0]).toEqual({ name: "1_a", sql: "CREATE TABLE a (x INT);", checksum: migrationChecksum(bytes) });
  });
});

function file(name: string, sql = `CREATE TABLE "${name}" (x INT);`): MigrationFile {
  return { name, sql, checksum: migrationChecksum(new TextEncoder().encode(sql)) };
}

function row(name: string, overrides: Partial<MigrationRow> = {}): MigrationRow {
  return { migration_name: name, checksum: file(name).checksum, finished_at: 1785715283261, rolled_back_at: null, ...overrides };
}

describe("planMigrations", () => {
  it("lists every file as pending on a fresh database", () => {
    expect(planMigrations([file("1_a"), file("2_b")], []).pending.map((f) => f.name)).toEqual(["1_a", "2_b"]);
  });

  it("lists only the unrecorded files when partially applied", () => {
    expect(planMigrations([file("1_a"), file("2_b")], [row("1_a")]).pending.map((f) => f.name)).toEqual(["2_b"]);
  });

  it("counts a rolled-back row as not applied", () => {
    expect(planMigrations([file("1_a")], [row("1_a", { rolled_back_at: 1 })]).pending).toHaveLength(1);
  });

  it("reports a row that neither finished nor was rolled back as failed", () => {
    expect(planMigrations([file("1_a")], [row("1_a", { finished_at: null })]).failed).toEqual(["1_a"]);
  });

  it("reports an applied migration whose file changed without scheduling it again", () => {
    const plan = planMigrations([file("1_a", "CREATE TABLE changed (x INT);")], [row("1_a")]);
    expect({ pending: plan.pending, mismatch: plan.checksumMismatch }).toEqual({ pending: [], mismatch: ["1_a"] });
  });

  it("reports recorded migrations that have no folder", () => {
    expect(planMigrations([file("1_a")], [row("1_a"), row("9_newer")]).unknown).toEqual(["9_newer"]);
  });
});

/** An in-memory stand-in: tables are names, migrate() applies CREATE TABLE and the bookkeeping insert. */
function fakeDb(opts: { tables?: string[]; rows?: MigrationRow[]; failOn?: string } = {}) {
  const tables = new Set(opts.tables ?? []);
  const rows: MigrationRow[] = [...(opts.rows ?? [])];
  const inserted: unknown[][] = [];
  const migrateCalls: SqlStatement[][] = [];
  const db: SqlExecutor = {
    async query(sql) {
      if (sql.startsWith("CREATE TABLE IF NOT EXISTS \"_prisma_migrations\"")) { tables.add("_prisma_migrations"); return []; }
      if (sql.includes("FROM sqlite_master")) return [...tables].map((name) => ({ name }));
      if (sql.includes("FROM \"_prisma_migrations\"")) return rows.map((r) => ({ ...r }));
      throw new Error(`unexpected query ${sql}`);
    },
    async migrate(statements) {
      migrateCalls.push(statements);
      if (opts.failOn && statements.some((s) => s.sql.includes(opts.failOn!))) throw new Error("table already exists");
      for (const s of statements) {
        const created = /^CREATE TABLE "([^"]+)"/.exec(s.sql);
        if (created) tables.add(created[1]);
        if (s.sql.startsWith("INSERT INTO \"_prisma_migrations\"")) {
          const args = s.args ?? [];
          inserted.push(args);
          rows.push({ migration_name: String(args[3]), checksum: String(args[1]), finished_at: args[2], rolled_back_at: null });
        }
      }
    },
    transaction: vi.fn(),
    close: vi.fn(),
  };
  return { db, tables, rows, inserted, migrateCalls };
}

const clock = () => { let t = 1000; return () => t++; };
const ids = () => { let n = 0; return () => `id-${++n}`; };

describe("applyMigrations", () => {
  it("creates the bookkeeping table and applies every migration on a fresh database", async () => {
    const fake = fakeDb();
    const result = await applyMigrations(fake.db, [file("1_a"), file("2_b")], { now: clock(), newId: ids() });
    expect({ applied: result.applied, tables: [...fake.tables].sort() }).toEqual({ applied: ["1_a", "2_b"], tables: ["1_a", "2_b", "_prisma_migrations"] });
  });

  it("writes a bookkeeping row in Prisma's layout inside the same transaction as the migration", async () => {
    const fake = fakeDb();
    await applyMigrations(fake.db, [file("1_a")], { now: clock(), newId: ids() });
    const last = fake.migrateCalls[0].at(-1)!;
    expect(last.args).toEqual(["id-1", file("1_a").checksum, 1001, "1_a", 1000, 1]);
  });

  it("applies only the missing migrations when partially applied", async () => {
    const fake = fakeDb({ tables: ["_prisma_migrations", "1_a"], rows: [row("1_a")] });
    expect((await applyMigrations(fake.db, [file("1_a"), file("2_b")])).applied).toEqual(["2_b"]);
  });

  it("does nothing when everything is recorded by Prisma itself", async () => {
    const fake = fakeDb({ tables: ["_prisma_migrations", "1_a", "2_b"], rows: [row("1_a"), row("2_b")] });
    const result = await applyMigrations(fake.db, [file("1_a"), file("2_b")]);
    expect({ applied: result.applied, migrateCalls: fake.migrateCalls.length }).toEqual({ applied: [], migrateCalls: 0 });
  });

  it("never re-applies a recorded migration whose file changed", async () => {
    const fake = fakeDb({ tables: ["_prisma_migrations"], rows: [row("1_a")] });
    const result = await applyMigrations(fake.db, [file("1_a", "CREATE TABLE other (x INT);")]);
    expect({ migrateCalls: fake.migrateCalls.length, mismatch: result.checksumMismatch }).toEqual({ migrateCalls: 0, mismatch: ["1_a"] });
  });

  it("stops at the first failure and names the migration", async () => {
    const fake = fakeDb({ failOn: "\"2_b\"" });
    const error = await applyMigrations(fake.db, [file("1_a"), file("2_b"), file("3_c")]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    const { code, params, message } = error as MigrationError;
    expect({ code, params }).toEqual({ code: "MIGRATION_APPLY_FAILED_AFTER", params: { name: "2_b", applied: "1_a", detail: "table already exists" } });
    // The English message the command line prints is the app's English text of the same code.
    expect(message).toBe(englishErrorText(errorInfo(code, params)));
  });

  it("says so when the very first migration fails", async () => {
    const fake = fakeDb({ failOn: "\"1_a\"" });
    const { code, params, message } = (await applyMigrations(fake.db, [file("1_a"), file("2_b")]).catch((e: unknown) => e)) as MigrationError;
    expect({ code, params }).toEqual({ code: "MIGRATION_APPLY_FAILED", params: { name: "1_a", detail: "table already exists" } });
    expect(message).toBe(englishErrorText(errorInfo(code, params)));
  });

  it("does not run the migrations after a failure", async () => {
    const fake = fakeDb({ failOn: "\"2_b\"" });
    await applyMigrations(fake.db, [file("1_a"), file("2_b"), file("3_c")]).catch(() => {});
    expect(fake.migrateCalls).toHaveLength(2);
  });

  it("reports what was applied before the failure", async () => {
    const fake = fakeDb({ failOn: "\"2_b\"" });
    const error = await applyMigrations(fake.db, [file("1_a"), file("2_b")]).catch((e: unknown) => e);
    expect((error as MigrationError).applied).toEqual(["1_a"]);
  });

  it("refuses to run anything while a failed migration is recorded", async () => {
    const fake = fakeDb({ tables: ["_prisma_migrations"], rows: [row("1_a", { finished_at: null })] });
    const { code, params, message } = (await applyMigrations(fake.db, [file("1_a"), file("2_b")]).catch((e: unknown) => e)) as MigrationError;
    expect({ code, params }).toEqual({ code: "MIGRATION_RECORDS_FAILED", params: { names: "1_a" } });
    expect(message).toBe(englishErrorText(errorInfo(code, params)));
    expect(fake.migrateCalls).toHaveLength(0);
  });

  it("sends each statement of the script separately", async () => {
    const fake = fakeDb();
    await applyMigrations(fake.db, [file("1_a", "CREATE TABLE \"x\" (a INT);\nCREATE TABLE \"y\" (b INT);")]);
    expect(fake.migrateCalls[0].map((s) => s.sql.slice(0, 18))).toEqual(["CREATE TABLE \"x\" (", "CREATE TABLE \"y\" (", "INSERT INTO \"_pris"]);
  });
});
