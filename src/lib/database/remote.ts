// What the settings page can do with the Turso database: check it, set up its schema, and copy the
// local file's rows into it. Every database is reached through an injected SqlExecutor.
import { AppError, errorDetail, errorInfo, type ErrorCode, type ErrorInfo, type ErrorParams } from "@/lib/errors";
import {
  MigrationError, applyMigrations, isApplicationTable, listTables, planMigrations, readMigrationRows,
  type MigrationFile, type SqlExecutor, type SqlStatement, type SqlValue,
} from "./core.mjs";

/** A refusal or failure the user can act on. */
export class DatabaseActionError extends AppError {
  constructor(code: ErrorCode, params?: ErrorParams, status: 400 | 409 = 409) {
    super(code, params, { status });
    this.name = "DatabaseActionError";
  }
}

/** Names of tables or migrations as one parameter: identifiers, so they are joined the same way in every language. */
function nameList(names: string[]): string {
  return names.join(", ");
}

/**
 * The ErrorInfo of anything a database action throws: an AppError's own, a MigrationError's code, and for
 * anything else (a driver or network error) `fallback` with the raw message as its `detail`.
 */
export function databaseErrorInfo(err: unknown, fallback: "DATABASE_ACTION_FAILED" | "DATABASE_CONNECTION_FAILED" = "DATABASE_ACTION_FAILED"): ErrorInfo {
  if (err instanceof AppError) return err.info;
  if (err instanceof MigrationError) return errorInfo(err.code, err.params);
  return errorInfo(fallback, { detail: errorDetail(err) });
}

export type TableCount = { name: string; rows: number };

export type RemoteStatus = {
  tables: TableCount[]; // application tables found, with their row counts
  migrationsTable: boolean;
  pending: string[];
  failed: string[];
};

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function countRows(db: Pick<SqlExecutor, "query">, table: string): Promise<number> {
  const rows = await db.query(`SELECT count(*) AS n FROM ${quoteIdent(table)}`);
  return Number(rows[0]?.n ?? 0);
}

/** Read-only: which application tables exist (with row counts) and which migrations are not applied. */
export async function remoteStatus(db: Pick<SqlExecutor, "query">, files: MigrationFile[]): Promise<RemoteStatus> {
  const names = (await listTables(db)).filter(isApplicationTable);
  const tables: TableCount[] = [];
  for (const name of names) tables.push({ name, rows: await countRows(db, name) });
  const rows = await readMigrationRows(db);
  const plan = planMigrations(files, rows ?? []);
  return { tables, migrationsTable: rows !== null, pending: plan.pending.map((file) => file.name), failed: plan.failed };
}

/** Parents before children; ties keep the given order. Throws on a cycle (Prisma's schema has none). */
export function dependencyOrder(tables: string[], parents: Record<string, string[]>): string[] {
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (table: string) => {
    if (state.get(table) === "done") return;
    if (state.get(table) === "visiting") throw new DatabaseActionError("FOREIGN_KEY_CYCLE", { table }, 400);
    state.set(table, "visiting");
    for (const parent of parents[table] ?? []) if (parent !== table && tables.includes(parent)) visit(parent);
    state.set(table, "done");
    order.push(table);
  };
  for (const table of tables) visit(table);
  return order;
}

/** Rows per insert batch: keeps each request to the remote small. */
export const COPY_BATCH_SIZE = 100;

type LocalTable = { name: string; columns: string[]; rows: Record<string, unknown>[] };

async function readLocal(local: Pick<SqlExecutor, "query">): Promise<LocalTable[]> {
  const names = (await listTables(local)).filter(isApplicationTable);
  const parents: Record<string, string[]> = {};
  for (const name of names) {
    const keys = await local.query(`SELECT "table" AS parent FROM pragma_foreign_key_list(?)`, [name]);
    parents[name] = keys.map((key) => String(key.parent));
  }
  const tables: LocalTable[] = [];
  for (const name of dependencyOrder(names, parents)) {
    const rows = await local.query(`SELECT * FROM ${quoteIdent(name)}`);
    tables.push({ name, columns: rows.length > 0 ? Object.keys(rows[0]) : [], rows });
  }
  return tables;
}

function insertStatements(table: LocalTable): SqlStatement[] {
  const columns = table.columns.map(quoteIdent).join(", ");
  const placeholders = table.columns.map(() => "?").join(", ");
  const sql = `INSERT INTO ${quoteIdent(table.name)} (${columns}) VALUES (${placeholders})`;
  return table.rows.map((row) => ({ sql, args: table.columns.map((column) => row[column] as SqlValue) }));
}

/**
 * Copies every row of every application table of the local database into the remote one, parents
 * first, inside one remote transaction. Only reads the local database. Refuses unless the remote has
 * every local table and all of its application tables are empty; nothing is ever overwritten.
 */
export async function copyLocalToRemote(
  local: Pick<SqlExecutor, "query">,
  remote: Pick<SqlExecutor, "transaction">,
): Promise<TableCount[]> {
  const tables = await readLocal(local);
  return remote.transaction(async (tx) => {
    const remoteTables = (await listTables(tx)).filter(isApplicationTable);
    const missing = tables.map((table) => table.name).filter((name) => !remoteTables.includes(name));
    if (missing.length > 0) {
      throw new DatabaseActionError("REMOTE_TABLES_MISSING", { tables: nameList(missing) });
    }
    const nonEmpty: string[] = [];
    for (const name of remoteTables) if ((await countRows(tx, name)) > 0) nonEmpty.push(name);
    if (nonEmpty.length > 0) {
      throw new DatabaseActionError("REMOTE_NOT_EMPTY", { tables: nameList(nonEmpty) });
    }
    for (const table of tables) {
      const statements = insertStatements(table);
      for (let i = 0; i < statements.length; i += COPY_BATCH_SIZE) await tx.batch(statements.slice(i, i + COPY_BATCH_SIZE));
    }
    return tables.map((table) => ({ name: table.name, rows: table.rows.length }));
  });
}

/** Applies the pending migrations; refuses a recorded failure (see applyMigrations). */
export function applySchema(remote: SqlExecutor, files: MigrationFile[]) {
  return applyMigrations(remote, files);
}

/** The copy needs the remote schema to be current, so a database with pending migrations is refused first. */
export async function copyWhenReady(
  local: Pick<SqlExecutor, "query">,
  remote: Pick<SqlExecutor, "query" | "transaction">,
  files: MigrationFile[],
): Promise<TableCount[]> {
  const status = await remoteStatus(remote, files);
  if (status.failed.length > 0) {
    throw new DatabaseActionError("REMOTE_MIGRATIONS_FAILED", { names: nameList(status.failed) });
  }
  if (status.pending.length > 0) {
    throw new DatabaseActionError("REMOTE_SCHEMA_OUTDATED", { count: status.pending.length });
  }
  return copyLocalToRemote(local, remote);
}
