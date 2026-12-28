/**
 * Errors of choosing, checking and setting up the database. The TURSO_URL_* problem codes and the
 * MIGRATION_* codes are also produced by the plain-JavaScript files under src/lib/database, which carry
 * their own English text for the command line; a test keeps the two in step.
 */
export const databaseErrors = {
  TURSO_URL_MALFORMED: "数据库地址格式不正确，应形如 libsql://<数据库名>.turso.io。",
  TURSO_URL_SCHEME: "数据库地址只支持 libsql://、https:// 或 wss:// 开头。",
  TURSO_URL_NO_HOST: "数据库地址缺少主机名。",
  TURSO_URL_EXTRAS: "数据库地址不能带账号、查询参数或 #；令牌请填在令牌框里。",
  /** A refused URL in a save request: generic, so the answer never repeats what was sent. */
  TURSO_URL_INVALID: "数据库地址只支持 libsql://、https:// 或 wss:// 开头，且不能带账号、查询参数或 #。",
  TURSO_NOT_CONFIGURED: "还没有保存 Turso 数据库地址。",
  TURSO_TOKEN_REQUIRED: "更换数据库地址需要重新输入令牌。",
  /** Followed by its cause: which TURSO_URL_* problem the saved URL has. */
  DATABASE_CONFIG_INVALID: "数据库配置有误，请在设置页修改：",
  LOCAL_DATABASE_NOT_FOUND: "找不到本地数据库文件，没有可复制的数据。",
  DATABASE_TEST_TIMEOUT: "连接失败：连接超时。",
  DATABASE_CONNECTION_FAILED: "连接失败：{detail}",
  DATABASE_ACTION_FAILED: "数据库操作没有完成：{detail}",
  FOREIGN_KEY_CYCLE: "表之间的外键形成了环（{table}），无法确定复制顺序。",
  REMOTE_TABLES_MISSING: "Turso 数据库缺少这些表：{tables}。请先点「应用数据库结构」。",
  REMOTE_NOT_EMPTY: "Turso 数据库里已有数据（{tables}），不会覆盖。只有远程所有表都为空时才能复制。",
  REMOTE_MIGRATIONS_FAILED: "Turso 数据库里有未完成的迁移记录（{names}），需要先手动处理。",
  REMOTE_SCHEMA_OUTDATED: "Turso 数据库的结构还不是最新（{count} 个迁移未应用）。请先点「应用数据库结构」。",
  MIGRATION_RECORDS_FAILED: "数据库里有未完成的迁移记录（{names}），需要先手动处理，本次没有应用任何迁移。",
  MIGRATION_APPLY_FAILED: "应用迁移 {name} 失败。这一个迁移没有留下任何改动，后面的迁移没有执行。原因：{detail}",
  MIGRATION_APPLY_FAILED_AFTER: "应用迁移 {name} 失败。本次已应用 {applied}；这一个迁移没有留下任何改动，后面的迁移没有执行。原因：{detail}",
};
