import { describe, it, expect } from "vitest";
import type { DatabaseSettingsView } from "./databaseSettings";
import {
  activeDatabaseText, canUseRemoteActions, copyResultLines, databaseChangedFields, databaseFormFromView, databaseTestLines,
  migrateResultLines, parseDatabaseSettingsView, remoteActionsNote, parseDatabaseTestResult, tokenPlaceholder, tokenReentryHint, tursoUrlHint,
} from "./databaseView";

const local: DatabaseSettingsView = {
  tursoUrl: "", authTokenSet: false, authTokenLast4: "", active: "local", localUrl: "file:./dev.db", configError: "",
};
const turso: DatabaseSettingsView = { ...local, tursoUrl: "libsql://db-me.turso.io", authTokenSet: true, authTokenLast4: "7788", active: "turso" };

describe("parseDatabaseSettingsView", () => {
  it("accepts a valid view", () => {
    expect(parseDatabaseSettingsView(turso)).toEqual(turso);
  });

  it("throws on an unknown active value", () => {
    expect(() => parseDatabaseSettingsView({ ...turso, active: "remote" })).toThrow();
  });
});

describe("parseDatabaseTestResult", () => {
  it("accepts a failure", () => {
    expect(parseDatabaseTestResult({ ok: false, error: "x" })).toEqual({ ok: false, error: "x" });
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
    expect(tokenPlaceholder(turso)).toBe("已设置(末四位 ••••7788),留空表示不修改");
  });

  it("asks for a token when none is saved", () => {
    expect(tokenPlaceholder(local)).toBe("请输入 Turso 令牌");
  });

  it("asks for the token again when the URL changes", () => {
    expect(tokenReentryHint({ tursoUrl: "libsql://other.turso.io", authToken: "" }, turso)).toBe("更换数据库地址需要重新输入令牌");
  });

  it("does not ask for the token when the URL is cleared", () => {
    expect(tokenReentryHint({ tursoUrl: "", authToken: "" }, turso)).toBeNull();
  });

  it("explains a URL with the wrong scheme while typing", () => {
    expect(tursoUrlHint({ tursoUrl: "http://db.turso.io", authToken: "" })).toBe("数据库地址只支持 libsql://、https:// 或 wss:// 开头。");
  });
});

describe("activeDatabaseText", () => {
  it("names the local file", () => {
    expect(activeDatabaseText(local).text).toBe("当前使用:本地文件(file:./dev.db)");
  });

  it("names the Turso database", () => {
    expect(activeDatabaseText(turso).text).toBe("当前使用:Turso(libsql://db-me.turso.io)");
  });

  it("warns about an unusable saved URL", () => {
    expect(activeDatabaseText({ ...turso, active: "invalid", configError: "坏了。" }).tone).toBe("warn");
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
    expect(remoteActionsNote({ tursoUrl: "libsql://x.turso.io", authToken: "t" }, local)).toBe("请先保存");
  });

  it("says a Turso URL is needed on the local file", () => {
    expect(remoteActionsNote(databaseFormFromView(local), local)).toBe("保存 Turso 地址后可用");
  });

  it("is null when the actions are enabled", () => {
    expect(remoteActionsNote(databaseFormFromView(turso), turso)).toBeNull();
  });
});

describe("result lines", () => {
  it("reports the pending migration count", () => {
    const lines = databaseTestLines({ ok: true, tables: [], migrationsTable: false, pending: ["1", "2"], failed: [] });
    expect(lines.at(-1)).toEqual({ ok: false, text: "有 2 个迁移未应用,请点「应用数据库结构」" });
  });

  it("lists tables with their row counts", () => {
    const lines = databaseTestLines({ ok: true, tables: [{ name: "Skill", rows: 3 }], migrationsTable: true, pending: [], failed: [] });
    expect(lines[1].text).toBe("数据表 1 个:Skill(3 行)");
  });

  it("shows a connection failure", () => {
    expect(databaseTestLines({ ok: false, error: "401" })).toEqual([{ ok: false, text: "连接失败 — 401" }]);
  });

  it("says when there was nothing to migrate", () => {
    expect(migrateResultLines({ applied: [], alreadyApplied: ["1"], checksumMismatch: [] })[0].text).toBe("数据库结构已是最新,没有需要应用的迁移");
  });

  it("totals the copied rows", () => {
    expect(copyResultLines([{ name: "A", rows: 2 }, { name: "B", rows: 3 }])[0].text).toBe("已复制 5 行数据");
  });
});
