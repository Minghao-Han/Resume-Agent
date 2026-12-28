// Database selection and the libSQL migration runner. Plain JavaScript (ESM, JSDoc types) because
// bin/resume-agent.js runs the same code at launch, before the Next.js server exists; the app's
// TypeScript imports it directly. Only Node built-ins: no package is imported here.
import { createHash, randomUUID } from "node:crypto";
import { TURSO_URL_PROBLEMS, tursoUrlProblem } from "./url.mjs";

/** @typedef {Record<string, string | undefined>} EnvSource */
/**
 * @typedef {{ kind: "local", url: string }
 *   | { kind: "turso", url: string, authToken: string }
 *   | { kind: "invalid", code: import("./url.mjs").TursoUrlProblem, error: string }} DatabaseSelection
 * For "invalid", `code` is the error code of the URL's problem and `error` its English text.
 */
/** @typedef {null | string | number | bigint | ArrayBuffer | Uint8Array | boolean} SqlValue */
/** @typedef {{ sql: string, args?: SqlValue[] }} SqlStatement */
/** @typedef {Record<string, unknown>} SqlRow */
/**
 * @typedef {{
 *   query(sql: string, args?: SqlValue[]): Promise<SqlRow[]>,
 *   batch(statements: SqlStatement[]): Promise<void>,
 * }} SqlTransaction
 */
/**
 * What the runner and the copy need from a database. `migrate` runs the statements in one
 * transaction with foreign keys switched off around it (libSQL's `migrate`), `transaction` runs an
 * interactive write transaction that is committed when `fn` resolves and rolled back when it throws.
 * @typedef {{
 *   query(sql: string, args?: SqlValue[]): Promise<SqlRow[]>,
 *   migrate(statements: SqlStatement[]): Promise<void>,
 *   transaction<T>(fn: (tx: SqlTransaction) => Promise<T>): Promise<T>,
 *   close(): void,
 * }} SqlExecutor
 */
/** @typedef {{ name: string, sql: string, checksum: string }} MigrationFile */
/** @typedef {{ migration_name: string, checksum: string, finished_at: unknown, rolled_back_at: unknown }} MigrationRow */
/**
 * @typedef {{
 *   applied: string[], pending: MigrationFile[], failed: string[], checksumMismatch: string[], unknown: string[],
 * }} MigrationPlan
 */

/** The keys of the data-dir `.env` that choose the database. */
export const DATABASE_ENV_KEYS = ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"];

/** Today's default when `DATABASE_URL` is unset (kept byte-for-byte). */
export const DEFAULT_LOCAL_URL = "file:./dev.db";

/**
 * The process environment with the data-dir `.env` values of the Turso keys on top (a key present in
 * the file wins even when empty). `DATABASE_URL` keeps coming from the process environment only.
 * @param {EnvSource} processEnv
 * @param {Record<string, string> | null} fileValues parsed data-dir `.env`, null when missing
 * @returns {EnvSource}
 */
export function databaseSource(processEnv, fileValues) {
  /** @type {EnvSource} */
  const source = { ...processEnv };
  if (fileValues !== null) {
    for (const key of DATABASE_ENV_KEYS) if (Object.hasOwn(fileValues, key)) source[key] = fileValues[key];
  }
  return source;
}

/**
 * Which database a configuration selects: Turso when `TURSO_DATABASE_URL` is non-empty, the local file
 * from `DATABASE_URL` otherwise. An unusable Turso URL never falls back to the local file.
 * @param {EnvSource} source
 * @returns {DatabaseSelection}
 */
export function selectDatabase(source) {
  const url = (source.TURSO_DATABASE_URL ?? "").trim();
  if (url === "") return { kind: "local", url: source.DATABASE_URL ?? DEFAULT_LOCAL_URL };
  const problem = tursoUrlProblem(url);
  if (problem !== null) return { kind: "invalid", code: problem, error: TURSO_URL_PROBLEMS[problem] };
  return { kind: "turso", url, authToken: (source.TURSO_AUTH_TOKEN ?? "").trim() };
}

/**
 * Identity of a selection, for "did the configuration change"; the token only enters as a hash.
 * @param {DatabaseSelection} selection
 * @returns {string}
 */
export function selectionKey(selection) {
  const parts = selection.kind === "turso"
    ? [selection.kind, selection.url, createHash("sha256").update(selection.authToken).digest("hex")]
    : selection.kind === "local" ? [selection.kind, selection.url] : [selection.kind, selection.code];
  return JSON.stringify(parts);
}

/** Prisma's own bookkeeping table for SQLite, column for column. */
export const PRISMA_MIGRATIONS_DDL = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)`;

const INSERT_MIGRATION_ROW = `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count") VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`;

/**
 * Tables that hold application data: everything except SQLite's, libSQL's and Prisma's own.
 * @param {string} name
 * @returns {boolean}
 */
export function isApplicationTable(name) {
  return !/^(?:sqlite_|libsql_|_litestream)/i.test(name) && name !== "_prisma_migrations";
}

/**
 * Checksum Prisma records for a migration: sha256 of the file's bytes, lowercase hex.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function migrationChecksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Splits a migration script into statements at top-level semicolons; quotes, `--` and block comments
 * are respected, comment-only pieces are dropped. (Prisma's SQLite migrations contain no triggers.)
 * @param {string} sql
 * @returns {string[]}
 */
export function splitSqlStatements(sql) {
  /** @type {string[]} */
  const statements = [];
  let start = 0;
  let code = false; // whether the current piece has anything besides whitespace and comments
  let i = 0;
  const push = (end) => {
    if (code) statements.push(sql.slice(start, end).trim());
    start = end + 1;
    code = false;
  };
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
    } else if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const close = ch === "[" ? "]" : ch;
      let j = i + 1;
      for (;;) {
        const end = sql.indexOf(close, j);
        if (end === -1) { j = sql.length; break; }
        // A doubled quote is an escaped quote inside the literal.
        if (close !== "]" && sql[end + 1] === close) { j = end + 2; continue; }
        j = end + 1;
        break;
      }
      code = true;
      i = j;
    } else if (ch === ";") {
      push(i);
      i += 1;
    } else {
      if (!/\s/.test(ch)) code = true;
      i += 1;
    }
  }
  push(sql.length);
  return statements;
}

/**
 * Reads `<dir>/<name>/migration.sql` for every migration folder, in name order (as Prisma does).
 * @param {string} dir
 * @param {{ readdirSync(path: string, options: { withFileTypes: true }): { name: string, isDirectory(): boolean }[], readFileSync(path: string): Uint8Array }} fs
 * @returns {MigrationFile[]}
 */
export function readMigrationFiles(dir, fs) {
  const names = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  return names.map((name) => {
    const bytes = fs.readFileSync(`${dir}/${name}/migration.sql`);
    return { name, sql: new TextDecoder().decode(bytes), checksum: migrationChecksum(bytes) };
  });
}

/**
 * The tables of a database (all of them, including SQLite's and Prisma's).
 * @param {Pick<SqlExecutor, "query">} db
 * @returns {Promise<string[]>}
 */
export async function listTables(db) {
  const rows = await db.query(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`);
  return rows.map((row) => String(row.name));
}

/**
 * The bookkeeping rows, or null when the database has no `_prisma_migrations` table.
 * @param {Pick<SqlExecutor, "query">} db
 * @returns {Promise<MigrationRow[] | null>}
 */
export async function readMigrationRows(db) {
  if (!(await listTables(db)).includes("_prisma_migrations")) return null;
  const rows = await db.query(`SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations"`);
  return rows.map((row) => ({
    migration_name: String(row.migration_name),
    checksum: String(row.checksum),
    finished_at: row.finished_at ?? null,
    rolled_back_at: row.rolled_back_at ?? null,
  }));
}

/**
 * Compares the migration folders with the bookkeeping rows, by Prisma's rules: a row counts as applied
 * when it finished and was not rolled back; a row that neither finished nor was rolled back is a failed
 * migration and blocks everything until resolved by hand.
 * @param {MigrationFile[]} files
 * @param {MigrationRow[]} rows
 * @returns {MigrationPlan}
 */
export function planMigrations(files, rows) {
  const done = rows.filter((row) => row.finished_at !== null && row.rolled_back_at === null);
  const appliedNames = new Set(done.map((row) => row.migration_name));
  const fileNames = new Set(files.map((file) => file.name));
  const failed = [...new Set(rows
    .filter((row) => row.finished_at === null && row.rolled_back_at === null)
    .map((row) => row.migration_name))];
  return {
    applied: files.filter((file) => appliedNames.has(file.name)).map((file) => file.name),
    pending: files.filter((file) => !appliedNames.has(file.name)),
    failed,
    checksumMismatch: files
      .filter((file) => appliedNames.has(file.name))
      .filter((file) => !done.some((row) => row.migration_name === file.name && row.checksum === file.checksum))
      .map((file) => file.name),
    unknown: [...appliedNames].filter((name) => !fileNames.has(name)).sort(),
  };
}

/** @typedef {"MIGRATION_RECORDS_FAILED" | "MIGRATION_APPLY_FAILED" | "MIGRATION_APPLY_FAILED_AFTER"} MigrationErrorCode */

/**
 * A migration run that stopped. `code` and `params` are the error code the app shows in the interface
 * language (src/lib/i18n/messages, errors.database); `message` is the same in English, for the command line.
 */
export class MigrationError extends Error {
  /**
   * @param {MigrationErrorCode} code
   * @param {Record<string, string>} params
   * @param {string} message
   * @param {string[]} applied migrations this run applied before stopping
   */
  constructor(code, params, message, applied) {
    super(message);
    this.name = "MigrationError";
    this.code = code;
    this.params = params;
    this.applied = applied;
  }
}

/**
 * Applies every migration that is not recorded yet, in name order, each in its own transaction
 * together with its bookkeeping row. Stops at the first failure. Never drops, resets or rewrites
 * anything, and never touches a migration already recorded.
 * @param {SqlExecutor} db
 * @param {MigrationFile[]} files
 * @param {{ now?: () => number, newId?: () => string }} [options]
 * @returns {Promise<{ applied: string[], alreadyApplied: string[], checksumMismatch: string[] }>}
 */
export async function applyMigrations(db, files, options = {}) {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? randomUUID;
  await db.query(PRISMA_MIGRATIONS_DDL);
  const plan = planMigrations(files, (await readMigrationRows(db)) ?? []);
  if (plan.failed.length > 0) {
    const names = plan.failed.join(", ");
    throw new MigrationError(
      "MIGRATION_RECORDS_FAILED",
      { names },
      `The database has unfinished migration records (${names}). Resolve them by hand first. No migration was applied this time.`,
      [],
    );
  }
  /** @type {string[]} */
  const applied = [];
  for (const file of plan.pending) {
    const startedAt = now();
    /** @type {SqlStatement[]} */
    const statements = splitSqlStatements(file.sql).map((sql) => ({ sql }));
    statements.push({ sql: INSERT_MIGRATION_ROW, args: [newId(), file.checksum, now(), file.name, startedAt, 1] });
    try {
      await db.migrate(statements);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (applied.length === 0) {
        throw new MigrationError(
          "MIGRATION_APPLY_FAILED",
          { name: file.name, detail },
          `Migration ${file.name} failed. It left no changes behind, and the migrations after it weren't run. Reason: ${detail}`,
          applied,
        );
      }
      const before = applied.join(", ");
      throw new MigrationError(
        "MIGRATION_APPLY_FAILED_AFTER",
        { name: file.name, applied: before, detail },
        `Migration ${file.name} failed. Applied before it: ${before}. The failed migration left no changes behind, and the migrations after it weren't run. Reason: ${detail}`,
        applied,
      );
    }
    applied.push(file.name);
  }
  return { applied, alreadyApplied: plan.applied, checksumMismatch: plan.checksumMismatch };
}

/**
 * @param {{ columns: string[], rows: ArrayLike<unknown>[] }} result
 * @returns {SqlRow[]}
 */
function toRows(result) {
  return result.rows.map((row) => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])));
}

/**
 * Wraps an `@libsql/client` Client (passed in, so this file imports no package).
 * @param {any} client
 * @returns {SqlExecutor}
 */
export function libsqlExecutor(client) {
  return {
    query: async (sql, args = []) => toRows(await client.execute({ sql, args })),
    async migrate(statements) {
      await client.migrate(statements);
    },
    async transaction(fn) {
      const tx = await client.transaction("write");
      try {
        const result = await fn({
          query: async (sql, args = []) => toRows(await tx.execute({ sql, args })),
          async batch(statements) {
            await tx.batch(statements);
          },
        });
        await tx.commit();
        return result;
      } catch (error) {
        if (!tx.closed) await tx.rollback().catch(() => {});
        throw error;
      } finally {
        tx.close();
      }
    },
    close: () => client.close(),
  };
}
