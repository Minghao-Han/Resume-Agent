// Browser-side helpers for the "数据库" section of /settings. Imports only zod, types and the
// dependency-free URL check, so nothing server-only reaches the client bundle.
import { z } from "zod";
import { tursoUrlProblem } from "@/lib/database/url.mjs";
import type { RemoteStatus, TableCount } from "@/lib/database/remote";
import type { DatabaseSettingsInput, DatabaseSettingsView } from "./databaseSettings";

export type DatabaseForm = DatabaseSettingsInput;

const viewSchema: z.ZodType<DatabaseSettingsView> = z.object({
  tursoUrl: z.string(),
  authTokenSet: z.boolean(),
  authTokenLast4: z.string(),
  active: z.enum(["local", "turso", "invalid"]),
  localUrl: z.string(),
  configError: z.string(),
});

const tableCountSchema: z.ZodType<TableCount> = z.object({ name: z.string(), rows: z.number() });

export type DatabaseTestResult = ({ ok: true } & RemoteStatus) | { ok: false; error: string };

const testResultSchema: z.ZodType<DatabaseTestResult> = z.union([
  z.object({
    ok: z.literal(true),
    tables: z.array(tableCountSchema),
    migrationsTable: z.boolean(),
    pending: z.array(z.string()),
    failed: z.array(z.string()),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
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

export function tokenPlaceholder(view: Pick<DatabaseSettingsView, "authTokenSet" | "authTokenLast4">): string {
  if (!view.authTokenSet) return "请输入 Turso 令牌";
  return view.authTokenLast4 === "" ? "已设置,留空表示不修改" : `已设置(末四位 ••••${view.authTokenLast4}),留空表示不修改`;
}

/** The server refuses a new URL without the token, so say so before the user saves (until a token is typed). */
export function tokenReentryHint(form: DatabaseForm, view: DatabaseSettingsView): string | null {
  if (form.authToken.trim() !== "") return null;
  const url = form.tursoUrl.trim();
  return view.authTokenSet && url !== "" && url !== view.tursoUrl ? "更换数据库地址需要重新输入令牌" : null;
}

/** Why the typed URL will be refused; null while it is empty or usable. */
export function tursoUrlHint(form: DatabaseForm): string | null {
  const url = form.tursoUrl.trim();
  return url === "" ? null : tursoUrlProblem(url);
}

/** The line that says which database the app uses now. */
export function activeDatabaseText(view: DatabaseSettingsView): { tone: "ok" | "warn"; text: string } {
  if (view.active === "turso") return { tone: "ok", text: `当前使用:Turso(${view.tursoUrl})` };
  if (view.active === "invalid") return { tone: "warn", text: `已保存的 Turso 地址不可用:${view.configError}应用暂时无法读写数据库。` };
  return { tone: "ok", text: `当前使用:本地文件(${view.localUrl})` };
}

/** Test, schema and copy act on the saved Turso database, so they need a clean form and a usable saved URL. */
export function canUseRemoteActions(form: DatabaseForm, view: DatabaseSettingsView): boolean {
  return databaseChangedFields(form, view).length === 0 && view.active === "turso";
}

/** Why the remote actions are disabled, or null when they are enabled. */
export function remoteActionsNote(form: DatabaseForm, view: DatabaseSettingsView): string | null {
  if (canUseRemoteActions(form, view)) return null;
  if (databaseChangedFields(form, view).length > 0) return "请先保存";
  return view.active === "invalid" ? "请先改正 Turso 地址" : "保存 Turso 地址后可用";
}

export type ResultLine = { ok: boolean; text: string };

export function databaseTestLines(result: DatabaseTestResult): ResultLine[] {
  if (!result.ok) return [{ ok: false, text: `连接失败 — ${result.error}` }];
  const lines: ResultLine[] = [{ ok: true, text: "连接成功" }];
  lines.push(result.tables.length === 0
    ? { ok: true, text: "还没有任何数据表" }
    : { ok: true, text: `数据表 ${result.tables.length} 个:${result.tables.map((t) => `${t.name}(${t.rows} 行)`).join("、")}` });
  if (result.failed.length > 0) {
    lines.push({ ok: false, text: `有未完成的迁移记录:${result.failed.join("、")},需要先手动处理` });
  } else if (result.pending.length > 0) {
    lines.push({ ok: false, text: `有 ${result.pending.length} 个迁移未应用,请点「应用数据库结构」` });
  } else {
    lines.push({ ok: true, text: "数据库结构已是最新" });
  }
  return lines;
}

export function migrateResultLines(result: MigrateResult): ResultLine[] {
  const lines: ResultLine[] = [result.applied.length === 0
    ? { ok: true, text: "数据库结构已是最新,没有需要应用的迁移" }
    : { ok: true, text: `已应用 ${result.applied.length} 个迁移:${result.applied.join("、")}` }];
  if (result.checksumMismatch.length > 0) {
    lines.push({ ok: false, text: `这些已应用的迁移文件和记录不一致(未重新执行):${result.checksumMismatch.join("、")}` });
  }
  return lines;
}

export function copyResultLines(tables: TableCount[]): ResultLine[] {
  const total = tables.reduce((sum, table) => sum + table.rows, 0);
  return [
    { ok: true, text: `已复制 ${total} 行数据` },
    ...tables.map((table) => ({ ok: true, text: `${table.name}:${table.rows} 行` })),
  ];
}
