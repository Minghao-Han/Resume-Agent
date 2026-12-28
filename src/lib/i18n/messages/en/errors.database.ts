import type { PluralMessage } from "../../translate";
import type { databaseErrors as zhDatabaseErrors } from "../zh/errors.database";

export const databaseErrors: Record<keyof typeof zhDatabaseErrors, string | PluralMessage> = {
  TURSO_URL_MALFORMED: "The database URL isn't valid. It should look like libsql://<database-name>.turso.io.",
  TURSO_URL_SCHEME: "The database URL must start with libsql://, https:// or wss://.",
  TURSO_URL_NO_HOST: "The database URL has no host name.",
  TURSO_URL_EXTRAS: "The database URL can't contain a user name, query parameters or #. Enter the token in the token field.",
  TURSO_URL_INVALID: "The database URL must start with libsql://, https:// or wss://, and can't contain a user name, query parameters or #.",
  TURSO_NOT_CONFIGURED: "No Turso URL is saved yet.",
  TURSO_TOKEN_REQUIRED: "Enter the token again to change the database URL.",
  DATABASE_CONFIG_INVALID: "The database settings aren't valid. Fix them in Settings: ",
  LOCAL_DATABASE_NOT_FOUND: "The local database file wasn't found, so there's nothing to copy.",
  DATABASE_TEST_TIMEOUT: "Couldn't connect: the connection timed out.",
  DATABASE_CONNECTION_FAILED: "Couldn't connect: {detail}",
  DATABASE_ACTION_FAILED: "The database operation didn't finish: {detail}",
  FOREIGN_KEY_CYCLE: "The foreign keys between tables form a cycle ({table}), so the copy order can't be worked out.",
  REMOTE_TABLES_MISSING: "The Turso database is missing these tables: {tables}. Select “Apply schema” first.",
  REMOTE_NOT_EMPTY: "The Turso database already has data ({tables}), and it won't be overwritten. Copying only works when every Turso table is empty.",
  REMOTE_MIGRATIONS_FAILED: "The Turso database has unfinished migration records ({names}). Resolve them by hand first.",
  REMOTE_SCHEMA_OUTDATED: {
    one: "The Turso database schema isn't up to date ({count} migration not applied). Select “Apply schema” first.",
    other: "The Turso database schema isn't up to date ({count} migrations not applied). Select “Apply schema” first.",
  },
  MIGRATION_RECORDS_FAILED: "The database has unfinished migration records ({names}). Resolve them by hand first. No migration was applied this time.",
  MIGRATION_APPLY_FAILED: "Migration {name} failed. It left no changes behind, and the migrations after it weren't run. Reason: {detail}",
  MIGRATION_APPLY_FAILED_AFTER: "Migration {name} failed. Applied before it: {applied}. The failed migration left no changes behind, and the migrations after it weren't run. Reason: {detail}",
};
