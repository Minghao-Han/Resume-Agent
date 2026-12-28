import { describe, it, expect } from "vitest";
import { migrationChecksum, type MigrationFile, type SqlExecutor, type SqlRow, type SqlStatement, type SqlTransaction } from "./core.mjs";
import { copyLocalToRemote, copyWhenReady, DatabaseActionError, dependencyOrder, remoteStatus } from "./remote";

type Tables = Record<string, SqlRow[]>;

/** Answers the handful of queries remote.ts sends, over plain arrays. */
function answer(tables: Tables, parents: Record<string, string[]>, migrationRows: SqlRow[] | null, sql: string, args: unknown[] = []): SqlRow[] {
  if (sql.includes("FROM sqlite_master")) {
    const names = Object.keys(tables);
    return (migrationRows === null ? names : [...names, "_prisma_migrations"]).sort().map((name) => ({ name }));
  }
  if (sql.includes("pragma_foreign_key_list")) return (parents[String(args[0])] ?? []).map((parent) => ({ parent }));
  if (sql.includes("FROM \"_prisma_migrations\"")) return migrationRows ?? [];
  const count = /^SELECT count\(\*\) AS n FROM "([^"]+)"$/.exec(sql);
  if (count) return [{ n: tables[count[1]].length }];
  const all = /^SELECT \* FROM "([^"]+)"$/.exec(sql);
  if (all) return tables[all[1]];
  throw new Error(`unexpected query ${sql}`);
}

function localDb(tables: Tables, parents: Record<string, string[]> = {}) {
  const sent: string[] = [];
  const db: Pick<SqlExecutor, "query"> = {
    async query(sql, args) {
      sent.push(sql);
      return answer(tables, parents, [], sql, args);
    },
  };
  return { db, sent };
}

/** A remote whose transaction stages inserts and keeps them only when the callback resolves. */
function remoteDb(tables: Tables, opts: { migrationRows?: SqlRow[] | null; failOnBatch?: number } = {}) {
  const committed: SqlStatement[] = [];
  const batches: SqlStatement[][] = [];
  let rolledBack = false;
  const migrationRows = opts.migrationRows === undefined ? [] : opts.migrationRows;
  const query = async (sql: string, args?: unknown[]) => answer(tables, {}, migrationRows, sql, args);
  const db: Pick<SqlExecutor, "query" | "transaction"> = {
    query,
    async transaction<T>(fn: (tx: SqlTransaction) => Promise<T>): Promise<T> {
      const staged: SqlStatement[] = [];
      try {
        const result = await fn({
          query,
          async batch(statements) {
            batches.push(statements);
            if (opts.failOnBatch === batches.length) throw new Error("UNIQUE constraint failed");
            staged.push(...statements);
          },
        });
        committed.push(...staged);
        return result;
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  };
  return { db, committed, batches, wasRolledBack: () => rolledBack };
}

const localTables = (): Tables => ({
  Highlight: [{ id: "h1", experienceId: "e1", title: "A" }, { id: "h2", experienceId: "e1", title: "B" }],
  Experience: [{ id: "e1", title: "Intern" }],
  Skill: [],
});
const localParents = { Highlight: ["Experience"] };
const emptyRemote = (): Tables => ({ Experience: [], Highlight: [], Skill: [] });

describe("dependencyOrder", () => {
  it("puts parents before their children", () => {
    expect(dependencyOrder(["Highlight", "Experience"], { Highlight: ["Experience"] })).toEqual(["Experience", "Highlight"]);
  });

  it("keeps the given order for unrelated tables", () => {
    expect(dependencyOrder(["Skill", "Experience"], {})).toEqual(["Skill", "Experience"]);
  });

  it("ignores a self reference and a parent outside the list", () => {
    expect(dependencyOrder(["A"], { A: ["A", "Elsewhere"] })).toEqual(["A"]);
  });

  it("refuses a cycle", () => {
    expect(() => dependencyOrder(["A", "B"], { A: ["B"], B: ["A"] })).toThrow(DatabaseActionError);
  });
});

describe("copyLocalToRemote", () => {
  it("inserts parents before children", async () => {
    const remote = remoteDb(emptyRemote());
    await copyLocalToRemote(localDb(localTables(), localParents).db, remote.db);
    expect(remote.committed.map((s) => s.sql.split(" ")[2])).toEqual(["\"Experience\"", "\"Highlight\"", "\"Highlight\""]);
  });

  it("passes every column value as an argument", async () => {
    const remote = remoteDb(emptyRemote());
    await copyLocalToRemote(localDb(localTables(), localParents).db, remote.db);
    expect(remote.committed[1]).toEqual({ sql: `INSERT INTO "Highlight" ("id", "experienceId", "title") VALUES (?, ?, ?)`, args: ["h1", "e1", "A"] });
  });

  it("reports the row count of every table in copy order", async () => {
    const counts = await copyLocalToRemote(localDb(localTables(), localParents).db, remoteDb(emptyRemote()).db);
    expect(counts).toEqual([{ name: "Experience", rows: 1 }, { name: "Highlight", rows: 2 }, { name: "Skill", rows: 0 }]);
  });

  it("refuses when the remote already has data and names the non-empty tables", async () => {
    const remote = remoteDb({ ...emptyRemote(), Skill: [{ id: "s" }], Experience: [{ id: "x" }] });
    await expect(copyLocalToRemote(localDb(localTables(), localParents).db, remote.db))
      .rejects.toMatchObject({ info: { code: "REMOTE_NOT_EMPTY", params: { tables: "Experience, Skill" } }, status: 409 });
  });

  it("writes nothing when it refuses", async () => {
    const remote = remoteDb({ ...emptyRemote(), Skill: [{ id: "s" }] });
    await copyLocalToRemote(localDb(localTables(), localParents).db, remote.db).catch(() => {});
    expect(remote.batches).toHaveLength(0);
  });

  it("refuses when the remote lacks a local table", async () => {
    const remote = remoteDb({ Experience: [], Skill: [] });
    await expect(copyLocalToRemote(localDb(localTables(), localParents).db, remote.db)).rejects.toMatchObject({ info: { code: "REMOTE_TABLES_MISSING", params: { tables: "Highlight" } } });
  });

  it("rolls the whole copy back when an insert fails", async () => {
    const remote = remoteDb(emptyRemote(), { failOnBatch: 2 });
    await expect(copyLocalToRemote(localDb(localTables(), localParents).db, remote.db)).rejects.toThrow("UNIQUE constraint failed");
    expect({ rolledBack: remote.wasRolledBack(), committed: remote.committed }).toEqual({ rolledBack: true, committed: [] });
  });

  it("only reads the local database", async () => {
    const local = localDb(localTables(), localParents);
    await copyLocalToRemote(local.db, remoteDb(emptyRemote()).db);
    expect(local.sent.every((sql) => sql.startsWith("SELECT"))).toBe(true);
  });

  it("splits a large table into batches of 100", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ id: `s${i}` }));
    const remote = remoteDb(emptyRemote());
    await copyLocalToRemote(localDb({ Skill: many }).db, remote.db);
    expect(remote.batches.map((b) => b.length)).toEqual([100, 100, 50]);
  });
});

const files: MigrationFile[] = ["1_a", "2_b"].map((name) => ({ name, sql: "", checksum: migrationChecksum(new TextEncoder().encode(name)) }));
const done = (name: string) => ({ migration_name: name, checksum: "x", finished_at: 1, rolled_back_at: null });

describe("remoteStatus", () => {
  it("lists application tables with their row counts", async () => {
    const status = await remoteStatus(remoteDb({ Experience: [{ id: "e" }], Skill: [] }).db, files);
    expect(status.tables).toEqual([{ name: "Experience", rows: 1 }, { name: "Skill", rows: 0 }]);
  });

  it("counts every migration as pending when the bookkeeping table is missing", async () => {
    const status = await remoteStatus(remoteDb({}, { migrationRows: null }).db, files);
    expect({ migrationsTable: status.migrationsTable, pending: status.pending }).toEqual({ migrationsTable: false, pending: ["1_a", "2_b"] });
  });

  it("lists only the unapplied migrations", async () => {
    expect((await remoteStatus(remoteDb({}, { migrationRows: [done("1_a")] }).db, files)).pending).toEqual(["2_b"]);
  });
});

describe("copyWhenReady", () => {
  it("refuses while migrations are pending, before reading the local database", async () => {
    const local = localDb(localTables(), localParents);
    await expect(copyWhenReady(local.db, remoteDb(emptyRemote(), { migrationRows: [done("1_a")] }).db, files))
      .rejects.toMatchObject({ info: { code: "REMOTE_SCHEMA_OUTDATED", params: { count: 1 } } });
    expect(local.sent).toHaveLength(0);
  });

  it("copies when the remote schema is current", async () => {
    const remote = remoteDb(emptyRemote(), { migrationRows: [done("1_a"), done("2_b")] });
    expect(await copyWhenReady(localDb(localTables(), localParents).db, remote.db, files)).toHaveLength(3);
  });
});
