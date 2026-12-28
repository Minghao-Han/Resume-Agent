// Browser-side helpers for the database section of /settings. Imports only zod, types, the shared error
// and message helpers and the dependency-free URL check, so nothing server-only reaches the client bundle.
import { z } from "zod";
import { ApiError } from "@/lib/apiClient";
import { tursoUrlProblem } from "@/lib/database/url.mjs";
import { errorInfo, errorInfoSchema, errorText, type ErrorInfo } from "@/lib/errors";
import type { Translate } from "@/lib/i18n/translate";
import type { RemoteStatus, TableCount } from "@/lib/database/remote";
import type { DatabaseSettingsInput, DatabaseSettingsView } from "./databaseSettings";

export type DatabaseForm = DatabaseSettingsInput;

const viewSchema: z.ZodType<DatabaseSettingsView> = z.object({
  tursoUrl: z.string(),
  authTokenSet: z.boolean(),
  authTokenLast4: z.string(),
  active: z.enum(["local", "turso", "invalid"]),
  localUrl: z.string(),
  configError: errorInfoSchema.nullable(),
});

const tableCountSchema: z.ZodType<TableCount> = z.object({ name: z.string(), rows: z.number() });

export type DatabaseTestResult = ({ ok: true } & RemoteStatus) | { ok: false; error: ErrorInfo };

const testResultSchema: z.ZodType<DatabaseTestResult> = z.union([
  z.object({
    ok: z.literal(true),
    tables: z.array(tableCountSchema),
    migrationsTable: z.boolean(),
    pending: z.array(z.string()),
    failed: z.array(z.string()),
  }),
  z.object({ ok: z.literal(false), error: errorInfoSchema }),
]);

export type MigrateResult = { applied: string[]; alreadyApplied: string[]; checksumMismatch: string[] };

const migrateResultSchema: z.ZodType<MigrateResult> = z.object({
  applied: z.array(z.string()),
  alreadyApplied: z.array(z.string()),
  checksumMismatch: z.array(z.string()),
});

const copyResultSchema = z.object({ tables: z.array(tableCountSchema) });

/** Validates a `GET`/`PUT /api/settings/database` response; throws when it is malformed. */
export function parseDatabaseSettingsView(data: unknown): DatabaseSettingsView {
  return viewSchema.parse(data);
}

/** Validates a `POST /api/settings/database/test` response. */
export function parseDatabaseTestResult(data: unknown): DatabaseTestResult {
  return testResultSchema.parse(data);
}

/** Validates a `POST /api/settings/database/migrate` response. */
export function parseMigrateResult(data: unknown): MigrateResult {
  return migrateResultSchema.parse(data);
}

/** Validates a `POST /api/settings/database/copy` response. */
export function parseCopyResult(data: unknown): TableCount[] {
  return copyResultSchema.parse(data).tables;
}

/** The form as loaded from the saved view; the token box always starts empty. */
export function databaseFormFromView(view: DatabaseSettingsView): DatabaseForm {
  return { tursoUrl: view.tursoUrl, authToken: "" };
}

/** Fields whose value differs from the saved view; any text in the token box counts as a change. */
export function databaseChangedFields(form: DatabaseForm, view: DatabaseSettingsView): (keyof DatabaseForm)[] {
  const saved = databaseFormFromView(view);
  return (Object.keys(saved) as (keyof DatabaseForm)[]).filter((field) => form[field] !== saved[field]);
}

export function tokenPlaceholder(t: Translate, view: Pick<DatabaseSettingsView, "authTokenSet" | "authTokenLast4">): string {
  if (!view.authTokenSet) return t("settings.database.token.placeholder");
  return view.authTokenLast4 === "" ? t("settings.secret.set") : t("settings.secret.setLast4", { last4: view.authTokenLast4 });
}

/** The server refuses a new URL without the token, so say so before the user saves (until a token is typed). */
export function tokenReentryHint(t: Translate, form: DatabaseForm, view: DatabaseSettingsView): string | null {
  if (form.authToken.trim() !== "") return null;
  const url = form.tursoUrl.trim();
  return view.authTokenSet && url !== "" && url !== view.tursoUrl ? t("settings.database.token.reentry") : null;
}

/** Why the typed URL will be refused; null while it is empty or usable. */
export function tursoUrlHint(t: Translate, form: DatabaseForm): string | null {
  const url = form.tursoUrl.trim();
  const problem = url === "" ? null : tursoUrlProblem(url);
  return problem === null ? null : errorText(t, errorInfo(problem));
}

/** Test, schema and copy act on the saved Turso database, so they need a clean form and a usable saved URL. */
export function canUseRemoteActions(form: DatabaseForm, view: DatabaseSettingsView): boolean {
  return databaseChangedFields(form, view).length === 0 && view.active === "turso";
}

/** Why the remote actions are disabled, or null when they are enabled. */
export function remoteActionsNote(t: Translate, form: DatabaseForm, view: DatabaseSettingsView): string | null {
  if (canUseRemoteActions(form, view)) return null;
  if (databaseChangedFields(form, view).length > 0) return t("settings.database.maintenance.saveFirst");
  return view.active === "invalid" ? t("settings.database.maintenance.fixUrlFirst") : t("settings.database.maintenance.needsTurso");
}

export type ResultLine = { ok: boolean; text: string };

export function databaseTestLines(t: Translate, result: DatabaseTestResult): ResultLine[] {
  if (!result.ok) return [{ ok: false, text: errorText(t, result.error) }];
  const separator = t("common.listSeparator");
  const lines: ResultLine[] = [{ ok: true, text: t("settings.database.result.connected") }];
  lines.push(result.tables.length === 0
    ? { ok: true, text: t("settings.database.result.noTables") }
    : {
      ok: true,
      text: t("settings.database.result.tables", {
        count: result.tables.length,
        tables: result.tables.map((table) => t("settings.database.result.tableRows", { name: table.name, count: table.rows })).join(separator),
      }),
    });
  if (result.failed.length > 0) {
    lines.push({ ok: false, text: t("settings.database.result.failedMigrations", { names: result.failed.join(separator) }) });
  } else if (result.pending.length > 0) {
    lines.push({ ok: false, text: t("settings.database.result.pendingMigrations", { count: result.pending.length }) });
  } else {
    lines.push({ ok: true, text: t("settings.database.result.schemaCurrent") });
  }
  return lines;
}

export function migrateResultLines(t: Translate, result: MigrateResult): ResultLine[] {
  const separator = t("common.listSeparator");
  const lines: ResultLine[] = [result.applied.length === 0
    ? { ok: true, text: t("settings.database.result.nothingToApply") }
    : { ok: true, text: t("settings.database.result.applied", { count: result.applied.length, names: result.applied.join(separator) }) }];
  if (result.checksumMismatch.length > 0) {
    lines.push({ ok: false, text: t("settings.database.result.checksumMismatch", { names: result.checksumMismatch.join(separator) }) });
  }
  return lines;
}

export function copyResultLines(t: Translate, tables: TableCount[]): ResultLine[] {
  const total = tables.reduce((sum, table) => sum + table.rows, 0);
  return [
    { ok: true, text: t("settings.database.result.copied", { count: total }) },
    ...tables.map((table) => ({ ok: true, text: t("settings.database.result.copiedTable", { name: table.name, count: table.rows }) })),
  ];
}

/** What one of the three maintenance actions came back with; kept as data so its lines follow the interface language. */
export type ActionOutcome =
  | { action: "test"; result: DatabaseTestResult }
  | { action: "migrate"; result: MigrateResult }
  | { action: "copy"; tables: TableCount[] }
  | { action: "failed"; error: unknown };

/** Validates the response of `POST /api/settings/database/<action>`; throws when it is malformed. */
export function parseActionOutcome(action: "test" | "migrate" | "copy", data: unknown): ActionOutcome {
  if (action === "test") return { action, result: parseDatabaseTestResult(data) };
  if (action === "migrate") return { action, result: parseMigrateResult(data) };
  return { action, tables: parseCopyResult(data) };
}

/** The lines shown under the maintenance buttons. A failure shows the server's error code, or that nothing readable came back. */
export function actionOutcomeLines(t: Translate, outcome: ActionOutcome): ResultLine[] {
  switch (outcome.action) {
    case "test": return databaseTestLines(t, outcome.result);
    case "migrate": return migrateResultLines(t, outcome.result);
    case "copy": return copyResultLines(t, outcome.tables);
    case "failed": {
      const { error } = outcome;
      return [{ ok: false, text: error instanceof ApiError ? errorText(t, error.info) : t("settings.database.maintenance.noResponse") }];
    }
  }
}
