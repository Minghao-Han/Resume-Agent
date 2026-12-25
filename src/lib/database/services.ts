import type { DatabaseServices, TursoTarget } from "@/lib/settings/databaseHandlers";
import { DEFAULT_LOCAL_URL, type MigrationFile, type SqlExecutor } from "./core.mjs";
import { loadMigrationFiles, openLocalForReading, openTurso } from "./connect";
import { applySchema, copyWhenReady, remoteStatus } from "./remote";

export type ServiceDeps = {
  openRemote: (target: TursoTarget) => SqlExecutor;
  openLocal: () => SqlExecutor;
  migrations: () => MigrationFile[];
};

async function using<T>(db: SqlExecutor, fn: (db: SqlExecutor) => Promise<T>): Promise<T> {
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Each action opens its own connections and closes them when done, whatever happens. */
export function createDatabaseServices(deps: ServiceDeps): DatabaseServices {
  return {
    status: (target) => using(deps.openRemote(target), (remote) => remoteStatus(remote, deps.migrations())),
    migrate: (target) => using(deps.openRemote(target), (remote) => applySchema(remote, deps.migrations())),
    copy: (target) => using(deps.openRemote(target), (remote) =>
      using(deps.openLocal(), (local) => copyWhenReady(local, remote, deps.migrations()))),
  };
}

export function defaultDatabaseServices(): DatabaseServices {
  const cwd = process.cwd();
  return createDatabaseServices({
    openRemote: (target) => openTurso(target.url, target.authToken),
    // The local file the app used before Turso: DATABASE_URL from the process environment, as in db.ts.
    openLocal: () => openLocalForReading(process.env.DATABASE_URL ?? DEFAULT_LOCAL_URL, cwd),
    migrations: () => loadMigrationFiles(cwd),
  });
}
