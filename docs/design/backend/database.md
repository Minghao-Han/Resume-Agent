# 数据库组件(本地文件 / 可选 Turso)

## 1. 职责与边界

| 负责 | 不负责 |
|---|---|
| 决定应用连哪个数据库:本地 SQLite 文件(默认)或远程 Turso(libSQL) | 表结构本身(`prisma/schema.prisma` 与 `prisma/migrations/`) |
| 创建并持有唯一的 Prisma 客户端(`src/lib/db.ts` 导出的 `prisma`),配置变化时不重启就切换 | 业务查询(各路由照旧 `import { prisma } from "@/lib/db"`) |
| 在 Turso 上应用迁移(自带的迁移运行器) | 本地文件的迁移(仍由 `prisma migrate deploy` 负责,行为不变) |
| 设置页"数据库"一节:保存地址和令牌、测试连接、应用结构、把本地数据复制到 Turso | 在本地和 Turso 之间同步、合并或覆盖数据 |

文件:

| 文件 | 内容 |
|---|---|
| `src/lib/database/url.mjs` | `tursoUrlProblem`:地址校验(无依赖,浏览器、服务端、`bin` 共用) |
| `src/lib/database/core.mjs` | 选库(`databaseSource`、`selectDatabase`、`selectionKey`)和迁移运行器(`readMigrationFiles`、`planMigrations`、`applyMigrations`、`splitSqlStatements`、`libsqlExecutor`)。纯 JS + JSDoc,因为 `bin/resume-agent.js` 启动时也要用 |
| `src/lib/database/clientCache.ts` | `ClientCache`:按配置缓存客户端,配置变了就重建并释放旧的 |
| `src/lib/database/envFileReader.ts` | 同步读取数据目录 `.env`,文件不变(inode/大小/修改时间)就不重读 |
| `src/lib/database/remote.ts` | `remoteStatus`、`applySchema`、`copyLocalToRemote`、`copyWhenReady`、`dependencyOrder` |
| `src/lib/database/connect.ts`、`services.ts` | 打开真实的 libSQL 连接;把三个动作接到连接上(用完即关) |
| `src/lib/settings/databaseSettings.ts`、`databaseHandlers.ts`、`databaseView.ts` | 设置的存取、API 处理函数、页面用的纯函数 |

## 2. 配置

| 键 | 来源 | 含义 |
|---|---|---|
| `DATABASE_URL` | 只看进程环境(和以前一样;`bin` 设为 `file:~/.resume-agent/dev.db`) | 本地文件,缺省 `file:./dev.db` |
| `TURSO_DATABASE_URL` | 进程环境,数据目录 `.env` 里有这个键时以文件为准(哪怕为空) | 非空即使用 Turso;只接受 `libsql:`、`https:`、`wss:`,不能带账号、查询参数或 `#` |
| `TURSO_AUTH_TOKEN` | 同上 | Turso 令牌;只写入 `.env`(0600,原子替换),从不返回浏览器、不进日志和错误 |

选库规则(`selectDatabase`,纯函数):

```mermaid
flowchart TD
  A[TURSO_DATABASE_URL 去空白后] -->|空| L["本地文件:DATABASE_URL ?? file:./dev.db<br/>better-sqlite3 适配器(与以前完全相同)"]
  A -->|非空| V{地址合法?}
  V -->|是| T["Turso:libSQL 适配器 + TURSO_AUTH_TOKEN"]
  V -->|否| I["invalid:数据库访问抛出中文原因<br/>绝不回退到本地文件"]
```

## 3. 主要类型

```mermaid
classDiagram
  class SqlExecutor {
    query(sql, args) Promise~Row[]~
    migrate(statements) Promise~void~
    transaction(fn) Promise~T~
    close()
  }
  class ClientCache~C~ {
    current() C
  }
  class DatabaseSettingsStore {
    source() EnvSource
    view() DatabaseSettingsView
    save(DatabaseSettingsInput) DatabaseSettingsView
  }
  class DatabaseServices {
    status(target) RemoteStatus
    migrate(target) MigrateResult
    copy(target) TableCount[]
  }
  ClientCache --> "select()" DatabaseSelection
  DatabaseServices --> SqlExecutor : libsqlExecutor(@libsql/client)
  DatabaseSettingsStore --> EnvFileFs
```

`prisma` 是一个 Proxy:每次访问属性都取 `ClientCache.current()`。`current()` 同步读取 `.env`(没变就用缓存),选库,键(`selectionKey`,令牌只以 sha256 出现)没变就复用客户端,变了就新建,旧客户端 30 秒后 `$disconnect()`(让进行中的查询结束)。缓存放在 `globalThis.__prismaCache`(开发模式热重载复用)。

## 4. 迁移运行器

Prisma 7.9.1 的 `prisma migrate deploy` 不能对 libSQL 远程库执行:`prisma.config.ts` 的 `datasource` 只有 `url`/`shadowDatabaseUrl`,没有适配器选项;schema engine 只认 SQLite 的 `file:` 地址,`DATABASE_URL=libsql://…` 时报 `P1013: The scheme is not recognized`。所以自己写运行器,兼容 Prisma 的记录表。

```mermaid
sequenceDiagram
  participant C as 调用方(bin 或设置页)
  participant R as applyMigrations
  participant D as Turso(SqlExecutor)
  C->>R: 迁移文件(按名字排序,checksum = sha256(文件字节))
  R->>D: CREATE TABLE IF NOT EXISTS "_prisma_migrations"(Prisma 的列)
  R->>D: SELECT migration_name, checksum, finished_at, rolled_back_at
  R->>R: planMigrations:已应用 = finished_at 非空且未回滚
  alt 有"未完成"记录(finished_at 与 rolled_back_at 都为空)
    R-->>C: MigrationError,什么都不执行
  end
  loop 每个未应用的迁移
    R->>D: migrate([拆分后的语句…, INSERT 记录行])<br/>一个事务,前后关闭外键
    alt 失败
      D-->>R: 回滚
      R-->>C: MigrationError(迁移名、原因、本次已应用的)
    end
  end
  R-->>C: applied / alreadyApplied / checksumMismatch
```

记录行:`id` = UUID,`checksum`,`finished_at`、`started_at` = 毫秒时间戳整数(与 Prisma 在 SQLite 里写的相同),`logs`、`rolled_back_at` 为 NULL,`applied_steps_count` = 1。

运行时机:

| 场景 | 本地文件 | Turso |
|---|---|---|
| `resume-agent` 启动(`bin`) | `prisma migrate deploy` + `.last-migration` 标记,与以前完全相同 | 配置了 Turso 时再运行运行器;失败则退出并显示原因(令牌打码) |
| `npm run dev` | 不自动迁移(不变) | 不自动迁移;"测试连接"报告待应用的迁移数 |
| 设置页"应用数据库结构" | — | 运行运行器 |

## 5. 复制本地数据到 Turso

```mermaid
sequenceDiagram
  participant P as 设置页
  participant S as copyWhenReady
  participant L as 本地文件(只读 SELECT)
  participant T as Turso
  P->>S: POST /api/settings/database/copy {}
  S->>T: remoteStatus
  alt 有未应用或未完成的迁移
    S-->>P: 409 请先「应用数据库结构」
  end
  S->>L: 表清单、pragma_foreign_key_list、SELECT *(整数按 bigint 读取)
  S->>S: dependencyOrder(父表在前)
  S->>T: BEGIN(交互式写事务)
  S->>T: 远程是否有本地的全部表;每个应用表 count(*)
  alt 缺表 / 任一表非空
    S->>T: ROLLBACK
    S-->>P: 409 列出缺少或非空的表,不覆盖
  end
  S->>T: 按顺序批量 INSERT(每批 100 行)
  alt 任一插入失败
    S->>T: ROLLBACK(远程保持为空)
    S-->>P: 500 原因
  end
  S->>T: COMMIT
  S-->>P: { tables: [{ name, rows }] }
```

应用表 = 除 `sqlite_*`、`libsql_*`、`_litestream*`、`_prisma_migrations` 以外的表。本地文件不存在时拒绝("找不到本地数据库文件"),不会让客户端新建一个空文件。

## 6. API

全部先过 `localOnlyError`(非本机 403);PUT/POST 要求 `application/json`(否则 415);令牌从不出现在任何响应里,错误信息中出现时替换为 `***`。

| 方法 | 路径 | 请求体(zod) | 成功 | 错误 |
|---|---|---|---|---|
| GET | `/api/settings/database` | — | `DatabaseSettingsView` `{ tursoUrl, authTokenSet, authTokenLast4, active: "local"\|"turso"\|"invalid", localUrl, configError }` | 500 |
| PUT | `/api/settings/database` | `databaseSettingsInputSchema` `{ tursoUrl, authToken }`(strict);`authToken` 空 = 不改;`tursoUrl` 空 = 切回本地并清空令牌 | 新的 view | 400 地址不合法 `{ error: TURSO_URL_ERROR, issues: ["tursoUrl"] }`;400 其他字段 `{ error: "请求内容不合法。", issues }`;400 已存令牌但改了地址没带新令牌 `{ error: "更换数据库地址需要重新输入令牌。", issues: ["authToken"] }` |
| POST | `/api/settings/database/test` | `{}`(strict) | `{ ok: true, tables, migrationsTable, pending, failed }` 或 `{ ok: false, error }`(连接失败、20 秒超时) | 400 未保存地址 / 地址无效 |
| POST | `/api/settings/database/migrate` | `{}` | `{ applied, alreadyApplied, checksumMismatch }` | 409 `{ error, applied }`(迁移停下);500 其他;400 同上 |
| POST | `/api/settings/database/copy` | `{}` | `{ tables: [{ name, rows }] }` | 409 远程非空 / 缺表 / 结构不是最新;500 插入失败(已回滚);400 同上 |

脚本保存地址和令牌(需从本机发出):

```bash
curl -X PUT http://localhost:3000/api/settings/database \
  -H 'content-type: application/json' \
  -d '{"tursoUrl":"libsql://<db>-<org>.turso.io","authToken":"<令牌>"}'
```

## 7. 依赖

- `@prisma/adapter-libsql@7.9.1`(owner 同意;与 `@prisma/client` 7.9.1 同版本),它带来 `@libsql/client`。
- 设置文件读写复用 `src/lib/settings/envFile.ts` 和 `runtime.ts` 的 `createEnvFileFs`;数据目录由 `resolveAppPaths` 决定。

## Decisions

- 兼容:两个键都不设时,`db.ts` 用和以前一字不差的 `PrismaBetterSqlite3({ url: process.env.DATABASE_URL ?? "file:./dev.db" })`;`bin` 的本地迁移步骤原样保留(测试:`selectDatabase` 的默认值与 `??` 语义用例;`bin` 的本地分支未改)。
- 兼容:`DATABASE_URL` 只从进程环境读,数据目录 `.env` 里的 `DATABASE_URL` 照旧不生效——以前就是这样,改了会让已有安装换库。
- 兼容:任何代码都不删除、移动或改写本地文件;复制只对本地发 SELECT(测试:复制前后本地文件 sha256 相同;只发 SELECT 的用例)。
- 兼容:清空地址即切回本地,本地数据原样还在(测试:`ClientCache` 切回本地、store 清空地址的用例)。
- 兼容:新键只追加到 `.env`,其他键和未知键保留(测试:store 保留 `LLM_API_KEY` 和自定义键)。
- 兼容:运行器认 Prisma 自己写的记录行,已记录的迁移永不重跑,checksum 不一致只报告(测试:Prisma 写入的 10 行 → 无事可做;checksum 不一致不重跑)。
- 地址无效时不回退到本地文件:回退会让数据静默写到别处。数据库访问直接报中文原因,设置页仍可修改。
- 地址里不允许账号、查询参数、`#`:令牌只能放令牌框,地址会显示在页面上。
- 清空地址时一并清空令牌:之后填任何地址都要重新输入令牌,留着旧令牌没有用处。
- 迁移在 libSQL 的 `migrate()` 里执行(事务前关外键、事务后开):Prisma 的重建表脚本自带 `PRAGMA foreign_keys=OFF`,但在事务里无效;外键开着时 `DROP TABLE` 父表会级联删除子表行(实测:用普通事务执行,Highlight 行全部丢失)。
- 迁移脚本按顶层分号拆成语句(认引号、注释);Prisma 的 SQLite 迁移不含触发器,拆分器不支持 `BEGIN…END` 触发器体。
- 迁移失败时不写"失败"记录(Prisma 会写):整个事务已回滚,数据库里没有半截改动,下次可直接重试。
- 运行器与选库写成 `core.mjs`(JS + JSDoc):`bin` 在 Next 服务器之前运行,不能加载 TS;打包时把 `core.mjs`、`url.mjs` 加进 `files`。
- 配置变化检测靠每次访问 `prisma` 时 `stat` 一次 `.env`:设置页保存和手改 `.env` 都不用重启;代价是每次访问一次系统调用。
- 旧客户端延迟 30 秒断开:切换瞬间正在执行的查询能完成。
- 复制在一个交互式事务里先检查"远程全空"再插入,检查和写入原子;每批 100 行减少往返次数。
- 复制前要求远程迁移全部已应用,保证列一致。
- 启动时每次都检查 Turso 的迁移(没有标记文件):远程库可能被别的机器改过,标记文件不可信;代价是启动时几次网络往返。

## Open questions

- 设置页切到 Turso 后,`resume-agent` 下次启动才会自动应用新版本带来的迁移;开发模式下需要手动点"应用数据库结构"。是否需要在服务器内部也自动应用?
- 打包后的 `next start` 是否能正确加载 `@libsql/client` 的原生模块(Next 默认把它列为外部包,`bin` 的 vendor-map 机制应能处理)未在本任务里验证(不允许 `npm run build`)。
- Windows 上本地 `file:C:/…` 路径交给 libSQL 读取(复制功能)未验证。
