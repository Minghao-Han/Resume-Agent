import { readFileSync, statSync } from "node:fs";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "@/generated/prisma/client";
import { resolveAppPaths } from "@/lib/agent/runtime";
import { ClientCache, type CacheState } from "@/lib/database/clientCache";
import { databaseSource, selectDatabase, type DatabaseSelection } from "@/lib/database/core.mjs";
import { cachedEnvFileReader } from "@/lib/database/envFileReader";

declare global {
  var __prismaCache: { state: CacheState<PrismaClient> } | undefined;
}

// Queries already running on a replaced client get this long to finish before it is closed.
const DISPOSE_DELAY_MS = 30_000;

function createClient(selection: Exclude<DatabaseSelection, { kind: "invalid" }>): PrismaClient {
  if (selection.kind === "turso") {
    const authToken = selection.authToken === "" ? undefined : selection.authToken;
    return new PrismaClient({ adapter: new PrismaLibSql({ url: selection.url, authToken }) });
  }
  // Exactly the previous client: DATABASE_URL, default file:./dev.db.
  return new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: selection.url }) });
}

function disposeLater(client: PrismaClient) {
  setTimeout(() => void client.$disconnect().catch(() => {}), DISPOSE_DELAY_MS).unref();
}

const readEnvFile = cachedEnvFileReader(resolveAppPaths(process.env, process.cwd()).envFile, { statSync, readFileSync });

// Reuse a single client across hot-reloads in dev so we don't exhaust sqlite connections.
const holder = globalThis.__prismaCache ?? { state: null };
if (process.env.NODE_ENV !== "production") globalThis.__prismaCache = holder;

const currentSelection = () => selectDatabase(databaseSource(process.env, readEnvFile()));

const cache = new ClientCache<PrismaClient>(
  { select: currentSelection, create: createClient, dispose: disposeLater },
  holder,
);

/**
 * The app's database client. A thin proxy: every access goes to the client for the current
 * configuration (local file, or Turso when TURSO_DATABASE_URL is set), so a change saved on the
 * settings page takes effect without a restart.
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = cache.current();
    const value: unknown = Reflect.get(client, property, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

/** Capture one database for the lifetime of a generation request. */
export function captureResumeDatabase() {
  const selection = currentSelection();
  const client = cache.current(selection);
  const scope = selection.kind === "invalid" ? undefined : JSON.stringify([selection.kind, selection.url]);
  return { client, scope };
}
