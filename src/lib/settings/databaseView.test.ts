import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/apiClient";
import { errorInfo } from "@/lib/errors";
import { createTranslator } from "@/lib/i18n/translate";
import type { DatabaseSettingsView } from "./databaseSettings";
import {
  actionOutcomeLines, canUseRemoteActions, copyResultLines, databaseChangedFields, databaseFormFromView, databaseTestLines,
  migrateResultLines, parseActionOutcome, parseDatabaseSettingsView, remoteActionsNote, parseDatabaseTestResult, tokenPlaceholder,
  tokenReentryHint, tursoUrlHint,
} from "./databaseView";

const t = createTranslator("zh");
const en = createTranslator("en");

const local: DatabaseSettingsView = {
  tursoUrl: "", authTokenSet: false, authTokenLast4: "", active: "local", localUrl: "file:./dev.db", configError: null,
};
const turso: DatabaseSettingsView = { ...local, tursoUrl: "libsql://db-me.turso.io", authTokenSet: true, authTokenLast4: "7788", active: "turso" };

describe("parseDatabaseSettingsView", () => {
  it("accepts a valid view", () => {
    expect(parseDatabaseSettingsView(turso)).toEqual(turso);
  });

  it("accepts the error code of an unusable saved URL, and refuses a sentence in its place", () => {
    const invalid = { ...turso, active: "invalid", configError: { code: "TURSO_URL_SCHEME" } };
    expect(parseDatabaseSettingsView(invalid)).toEqual(invalid);
    expect(() => parseDatabaseSettingsView({ ...invalid, configError: "坏了。" })).toThrow();
  });

  it("throws on an unknown active value", () => {
    expect(() => parseDatabaseSettingsView({ ...turso, active: "remote" })).toThrow();
  });
});

describe("parseDatabaseTestResult", () => {
  it("accepts a failure", () => {
    const failure = { ok: false, error: { code: "DATABASE_CONNECTION_FAILED", params: { detail: "x" } } };
    expect(parseDatabaseTestResult(failure)).toEqual(failure);
  });

  it("throws when a success lacks its fields", () => {
    expect(() => parseDatabaseTestResult({ ok: true })).toThrow();
  });
});

describe("form helpers", () => {
  it("starts with an empty token box", () => {
    expect(databaseFormFromView(turso)).toEqual({ tursoUrl: "libsql://db-me.turso.io", authToken: "" });
  });

  it("counts text in the token box as a change", () => {
    expect(databaseChangedFields({ tursoUrl: turso.tursoUrl, authToken: "t" }, turso)).toEqual(["authToken"]);
  });

  it("shows the token's last four when saved", () => {
    expect(tokenPlaceholder(t, turso)).toBe("已设置（末四位 ••••7788），留空表示不修改");
    expect(tokenPlaceholder(en, turso)).toBe("Already set (ends in ••••7788). Leave empty to keep it");
  });

  it("shows no characters of a short token", () => {
    expect(tokenPlaceholder(t, { authTokenSet: true, authTokenLast4: "" })).toBe("已设置，留空表示不修改");
  });

  it("asks for a token when none is saved", () => {
    expect(tokenPlaceholder(t, local)).toBe("请输入 Turso 令牌");
  });

  it("asks for the token again when the URL changes", () => {
    expect(tokenReentryHint(t, { tursoUrl: "libsql://other.turso.io", authToken: "" }, turso)).toBe("更换数据库地址需要重新输入令牌");
  });

  it("does not ask for the token when the URL is cleared", () => {
    expect(tokenReentryHint(t, { tursoUrl: "", authToken: "" }, turso)).toBeNull();
  });

  it("explains a URL with the wrong scheme while typing", () => {
    expect(tursoUrlHint(t, { tursoUrl: "http://db.turso.io", authToken: "" })).toBe("数据库地址只支持 libsql://、https:// 或 wss:// 开头。");
    expect(tursoUrlHint(en, { tursoUrl: "http://db.turso.io", authToken: "" })).toBe("The database URL must start with libsql://, https:// or wss://.");
    expect(tursoUrlHint(t, { tursoUrl: "  ", authToken: "" })).toBeNull();
  });
});

describe("canUseRemoteActions", () => {
  it("allows the actions with a clean form and a saved Turso URL", () => {
    expect(canUseRemoteActions(databaseFormFromView(turso), turso)).toBe(true);
  });

  it("disables them while there are unsaved changes", () => {
    expect(canUseRemoteActions({ tursoUrl: "libsql://other.turso.io", authToken: "" }, turso)).toBe(false);
  });

  it("disables them on the local file", () => {
    expect(canUseRemoteActions(databaseFormFromView(local), local)).toBe(false);
  });
});

describe("remoteActionsNote", () => {
  it("asks to save first while there are unsaved changes", () => {
    expect(remoteActionsNote(t, { tursoUrl: "libsql://x.turso.io", authToken: "t" }, local)).toBe("请先保存");
  });

  it("says a Turso URL is needed on the local file", () => {
    expect(remoteActionsNote(t, databaseFormFromView(local), local)).toBe("保存 Turso 地址后可用");
  });

  it("is null when the actions are enabled", () => {
    expect(remoteActionsNote(t, databaseFormFromView(turso), turso)).toBeNull();
  });
});

describe("result lines", () => {
  it("reports the pending migration count", () => {
    const lines = databaseTestLines(t, { ok: true, tables: [], migrationsTable: false, pending: ["1", "2"], failed: [] });
    expect(lines.at(-1)).toEqual({ ok: false, text: "有 2 个迁移未应用，请点「应用数据库结构」" });
  });

  it("lists tables with their row counts", () => {
    const result = { ok: true as const, tables: [{ name: "Skill", rows: 3 }, { name: "Tag", rows: 1 }], migrationsTable: true, pending: [], failed: [] };
    expect(databaseTestLines(t, result)[1].text).toBe("数据表 2 个：Skill（3 行）、Tag（1 行）");
    expect(databaseTestLines(en, result)[1].text).toBe("2 tables: Skill (3 rows), Tag (1 row)");
  });

  it("shows a connection failure by its error code", () => {
    const failure = { ok: false as const, error: errorInfo("DATABASE_CONNECTION_FAILED", { detail: "401" }) };
    expect(databaseTestLines(t, failure)).toEqual([{ ok: false, text: "连接失败：401" }]);
    expect(databaseTestLines(en, failure)).toEqual([{ ok: false, text: "Couldn't connect: 401" }]);
  });

  it("says when there was nothing to migrate", () => {
    expect(migrateResultLines(t, { applied: [], alreadyApplied: ["1"], checksumMismatch: [] })[0].text).toBe("数据库结构已是最新，没有需要应用的迁移");
  });

  it("names the applied migrations, in the singular for one", () => {
    const one = { applied: ["1_a"], alreadyApplied: [], checksumMismatch: [] };
    expect(migrateResultLines(t, one)[0].text).toBe("已应用 1 个迁移：1_a");
    expect(migrateResultLines(en, one)[0].text).toBe("Applied 1 migration: 1_a");
    expect(migrateResultLines(en, { ...one, applied: ["1_a", "2_b"] })[0].text).toBe("Applied 2 migrations: 1_a, 2_b");
  });

  it("totals the copied rows", () => {
    expect(copyResultLines(t, [{ name: "A", rows: 2 }, { name: "B", rows: 3 }]).map((line) => line.text)).toEqual(["已复制 5 行数据", "A：2 行", "B：3 行"]);
    expect(copyResultLines(en, [{ name: "A", rows: 1 }]).map((line) => line.text)).toEqual(["Copied 1 row", "A: 1 row"]);
  });
});

describe("action outcomes", () => {
  it("reads each action's response and turns it into its lines", () => {
    const outcome = parseActionOutcome("copy", { tables: [{ name: "A", rows: 2 }] });
    expect(actionOutcomeLines(t, outcome).map((line) => line.text)).toEqual(["已复制 2 行数据", "A：2 行"]);
    expect(actionOutcomeLines(t, parseActionOutcome("migrate", { applied: [], alreadyApplied: [], checksumMismatch: [] }))).toHaveLength(1);
    expect(() => parseActionOutcome("test", { tables: [] })).toThrow();
  });

  it("shows a refusal by the server's error code", () => {
    const error = new ApiError(errorInfo("REMOTE_SCHEMA_OUTDATED", { count: 1 }), 409);
    expect(actionOutcomeLines(t, { action: "failed", error })).toEqual([
      { ok: false, text: "Turso 数据库的结构还不是最新（1 个迁移未应用）。请先点「应用数据库结构」。" },
    ]);
    expect(actionOutcomeLines(en, { action: "failed", error })[0].text)
      .toBe("The Turso database schema isn't up to date (1 migration not applied). Select “Apply schema” first.");
  });

  it("says the server did not respond for anything else", () => {
    expect(actionOutcomeLines(t, { action: "failed", error: new TypeError("fetch failed") })).toEqual([
      { ok: false, text: "操作没有完成：服务器没有响应。可以再试一次。" },
    ]);
  });
});
