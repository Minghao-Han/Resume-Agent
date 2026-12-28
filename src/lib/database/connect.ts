// Opens real libSQL connections for the settings actions. The only file here that imports @libsql/client.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { createClient } from "@libsql/client";
import { AppError } from "@/lib/errors";
import { libsqlExecutor, readMigrationFiles, type MigrationFile, type SqlExecutor } from "./core.mjs";

export function openTurso(url: string, authToken: string): SqlExecutor {
  return libsqlExecutor(createClient({ url, authToken: authToken === "" ? undefined : authToken }));
}

/** The path a `file:` URL names, resolved against `cwd` (as the better-sqlite3 adapter does); null for other URLs. */
export function localFilePath(url: string, cwd: string): string | null {
  if (!url.startsWith("file:")) return null;
  const path = url.slice("file:".length).split("?")[0];
  if (path === "") return null;
  return isAbsolute(path) ? path : resolve(cwd, path);
}

/**
 * The local database, for reading only (the copy sends it nothing but SELECTs). Refuses a missing file
 * rather than letting the client create an empty one. Integers come back as bigint so none loses precision.
 */
export function openLocalForReading(url: string, cwd: string): SqlExecutor {
  const path = localFilePath(url, cwd);
  if (path === null || !existsSync(path)) throw new AppError("LOCAL_DATABASE_NOT_FOUND");
  return libsqlExecutor(createClient({ url: `file:${path}`, intMode: "bigint" }));
}

export function loadMigrationFiles(cwd: string): MigrationFile[] {
  return readMigrationFiles(resolve(cwd, "prisma", "migrations"), { readdirSync, readFileSync });
}
