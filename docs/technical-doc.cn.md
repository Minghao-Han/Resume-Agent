# 技术文档

面向后续维护/接手这个项目的开发者。涵盖：整体架构、技术栈、以及若干关键机制的具体实现方式（尤其是"未保存修改检测"这类容易被问到、但代码里分散在好几个文件的细节）。

产品功能层面的说明见 [`user-manual.cn.md`](./user-manual.cn.md)。

---

## 1. 项目定位

个人、本地运行的全栈应用（Next.js + Prisma/SQLite），用于把一份 JD 定制成一份 Typst 简历(内置的 skill 要求恰好一页,这是 skill 里的配置,代码不写死)。**单用户、无鉴权、无多租户**——`.claude/CLAUDE.md` 里明确写着这一点，Prisma schema 里也没有 `User` 模型，`PersonalInfo` 实质上是个单例表（代码里永远用 `findFirst`）。测试用 `vitest`(见第 12 节);`README.md`（本文档加入之前）曾是未修改过的 `create-next-app` 模板。

## 2. 技术栈

| 分类 | 依赖 | 版本 | 说明 |
|---|---|---|---|
| 框架 | `next` | 16.2.12 | App Router，只有 `src/app/`，无 `pages/` |
| | `react` / `react-dom` | 19.2.4 | |
| | `typescript` | ^5 | |
| DB / ORM | `prisma` / `@prisma/client` | ^7.9.1 | generator 输出到 `src/generated/prisma`（非默认位置） |
| | `@prisma/adapter-better-sqlite3` | ^7.9.1 | Prisma 7 的 driver adapter 模式，取代内置 query engine |
| AI / Agent | `openai` | ^7.82.1 | 自研 agent 框架(`src/lib/framework/`)用它调用任何兼容 OpenAI 的接口;简历生成走这条路 |
| | `@anthropic-ai/claude-agent-sdk` | ^0.3.220 | 只有悬浮助手仍走这个包(阶段 6 迁移;经历蒸馏已在阶段 4 迁到自建框架);**没有**直接用 `@anthropic-ai/sdk`（原生 Messages API） |
| | `zod` | ^4.4.3 | API 路由入参校验 + agent 结构化输出校验 + MCP 工具 schema |
| 编辑器/高亮 | `@uiw/react-codemirror` | ^4.25.11 | CodeMirror 6 的 React 封装 |
| | `@codemirror/language` | ^6.12.4 | 仅用它的 `StreamLanguage`/`StreamParser` 搭自定义 Typst 高亮 |
| Typst 编译 | `@myriaddreamin/typst.ts` | ^0.7.0 | 浏览器端 `$typst` 单例封装 |
| | `@myriaddreamin/typst-ts-web-compiler` | ^0.7.0 | wasm 编译器二进制 |
| | `@myriaddreamin/typst-ts-renderer` | ^0.7.0 | wasm 渲染器二进制 |
| 样式 | `tailwindcss` / `@tailwindcss/postcss` | ^4 | v4 的 PostCSS 插件模式，无 `tailwind.config.js` |
| 其它 | `uuid` | ^14.0.1 | |
| | `dotenv` | ^17.4.2 | `prisma.config.ts` 显式引入（Prisma CLI 上下文不走 Next.js 自己的 env 加载）;`src/lib/settings/envFile.ts` 用它解析设置页写入的 `.env` |
| 测试 | `vitest`(dev) | ^4.1.12 | 单元测试,`npm run check` = 类型检查 + lint + 测试 |

**RSC 使用极少**：只有 `src/app/layout.tsx`（根布局）和 `src/app/page.tsx`（首页）是纯 Server Component；其余所有页面组件和共享组件都标了 `"use client"`。没有用 Server Actions，所有数据流都是"客户端组件 → `src/lib/apiClient.ts` → `src/app/api/*` 路由"这一条路径，没有走 RSC 的服务端数据获取。

## 3. 目录结构

```
src/app/                    App Router 页面 + API 路由
  experience/                「经历蒸馏」页
  generate/                  「生成简历」页
  profile/                   「个人信息」页
  resumes/                   「历史简历」页
  templates/                 「模板编辑」页
  settings/                  「设置」页(模型配置)
  api/
    assistant/               悬浮助手的对话接口（+ new-session, mentionables）
    experience/distill/      经历蒸馏的接口(SSE 流,每轮一次单任务运行)
    experiences/[id]/        经历 CRUD
    profile/                 个人信息 CRUD
    resume/generate/         生成简历接口:SSE 流式返回进度,只做接线,逻辑在 src/lib/agent/generateHandler.ts
    settings/llm/            模型配置的读取、保存(+ test 子路由:测试连接)
    resumes/[id]/            历史简历 CRUD（+ pdf 子路由）
    templates/[id]/          模板 CRUD

src/components/              AssistantDrawer / ChatPanel / NavBar / RunProgress(生成进度面板) / ToastHost / TypstPreview

src/lib/                     跨功能工具：db.ts / apiClient.ts / apiError.ts /
                             defaultTemplate.ts / experienceApi.ts / toast.ts /
                             typstClient.ts / typstLanguage.ts / unsavedChanges.tsx /
                             useIsDarkMode.ts / localOnly.ts(只接受本机请求) /
                             generationEvents.ts / sseClient.ts / generateClient.ts /
                             runView.ts / generatePageView.ts(生成页的事件解析与状态)

src/lib/framework/           自研 agent 框架(不含简历业务知识):模型调用、工具注册表、
                             skill 加载、ReAct、规划、skill 解析、调度器、plan 缓存、事件总线
src/lib/settings/            模型配置的读写、校验、测试连接

src/lib/agent/               框架之外的业务逻辑
  runtime.ts / generateHandler.ts / generateDeps.ts / resumeWorkflow.ts / sse.ts / streamedRun.ts
                             简历生成:运行时装配、接口处理、运行后的后处理、SSE
  distillHandler.ts / distillWorkflow.ts
                             经历蒸馏:接口处理、单任务运行 extract-highlights 并校验结果
  tools/                     简历生成的工具(fetch_url、list_experiences、
                             list_supplementary_highlights、get_highlights、
                             get_profile、get_template、compile_document)
  typstCheck.ts              编译并量出页数、填充率
  keywordCoverage.ts         关键词覆盖检查
  core.ts                    Claude Agent SDK 最底层：runAgentTurn，封装 SDK 的 query()
  assistant.ts                悬浮助手(Agent SDK)
  templateSanitize.ts             模板脱敏替换(get_template 工具在用)
  typstOutput.ts / typstServerCompile.ts   服务端 Typst 编译与文本处理（无 SDK 调用）

skills/                      简历生成和经历蒸馏用的内置 skill(planning、plan、step、knowledge)和只给人看的 README.md

prisma/                      schema.prisma + migrations/（10 个迁移,最新一个删除了 `ResumeTemplate.calibration`）
.claude/                     CLAUDE.md（项目记忆）+ skills/（悬浮助手读写的技能文档;生成简历和经历蒸馏不读这里）
public/typst/                两个 wasm 二进制的拷贝目标（postinstall 生成，不进 git）
scripts/copy-typst-wasm.mjs  postinstall 脚本
storage/resumes/             已保存简历的 PDF 文件，按 <id>.pdf 平铺存放
```

## 4. 数据模型（`prisma/schema.prisma`）

| 模型 | 关键字段 | 说明 |
|---|---|---|
| `PersonalInfo` | name/phone/email/location/github/linkedin, `educations Education[]` | 实质单例（代码里始终 `findFirst`） |
| `Education` | school/degree/major/startDate/endDate/region/relevantCourses/gpa/sortOrder | `onDelete: Cascade` 挂在 `PersonalInfo` 下 |
| `Experience` | title/org/type/startDate/endDate/location/rawInput, `chatHistory String`（JSON 字符串）, `sessionId String?`, `highlights Highlight[]` | 一条 Experience 可以产出多条 Highlight（schema 注释明确说明） |
| `Highlight` | situation/task/action/result/quantify/resumeBullet, `tags String`（JSON 字符串数组）, sortOrder | `onDelete: Cascade` 挂在 `Experience` 下 |
| `ResumeTemplate` | name/typstSource, `isDefault Boolean` | 原来的 `calibration` 列随模板分析功能一起删除(迁移 `20261224120000_drop_template_calibration`) |
| `GeneratedResume` | label/jdSource/jdIsUrl/company/targetRoleTag/typstSource, `selectedHighlightIds String`, `chatHistory String`, `sessionId String?`, `pdfPath String?` | |

**设计取舍**：所有需要存数组/对象的字段（`chatHistory`、`tags`、`selectedHighlightIds`）都用 `String` 存 JSON 序列化后的文本，而不是用 JSON 类型列——这是 SQLite + Prisma 常见的折衷写法，读写时手动 `JSON.parse`/`JSON.stringify`（每个用到的路由里都有一个本地 `serialize()` helper 做这件事，`src/app/api/resumes/route.ts`、`src/app/api/resumes/[id]/route.ts` 里各自重复了一份，未抽取公共模块）。

## 5. 简历生成:自研 agent 框架

`/generate` 页面从头到尾跑在 `src/lib/framework/` 上,详细设计见 [`design/backend/agent-framework.md`](./design/backend/agent-framework.md),页面细节见 [`design/frontend.md`](./design/frontend.md)。要点:

- **流程**:`skills/resume-generation/SKILL.md` 用自然语言写了五步(读取 JD → 分析 JD → 选定亮点 → 生成 → 检查;检查只看是否符合模板);模型据此产出带依赖的 plan,固定的任务 0 为每个任务绑定 step skill(必要时生成一个新的,存到数据目录的 `skills/generated/`),plan 和绑定按内容哈希缓存;确定性的调度器按入度并发执行,每个任务以 ReAct 方式调用自己 skill 白名单里的工具,最后用 `submit_result` 按 skill 声明的结果格式提交。
- **工具**全部只读,带标记 `network` 或 `personal-data`;模型生成的 skill 不能同时用两类工具,也不能在依赖了个人数据的任务里联网。
- **bullet 的产生方式**由 skill 文件固定:`skill.json` 的 `toolArgs` 把 `get_highlights` 的列固定为已保存的 bullet 等,模型看不到也改不了;定制方法只写在 `skills/README.md`。
- **篇幅**只写在 knowledge `resume-one-page-fitting` 里;代码只如实报告页数和填充率,不判断成败。
- **接口**:`POST /api/resume/generate` 返回 SSE,最后一个事件 `RUN_FINISHED` 带后处理(终稿编译、检查结果、关键词覆盖)之后的最终结果;生成后的修改是只跑 `refine-resume` 一个任务的单任务运行。
- **模型配置**:设置页写入数据目录的 `.env`(权限 0600),每次运行时读取,不用重启。设置接口和生成接口只接受本机请求。

## 5A. Claude Agent SDK 会话机制(悬浮助手)

本节描述仍走 Agent SDK 的部分(悬浮助手)。旧的简历生成(`resumeGen.ts`、`autoConverge.ts`)、模板分析(`templateCalibration.ts`、`charRange.ts`)和旧的经历蒸馏(`starq.ts`)代码已删除。

### 5.1 最底层：`runAgentTurn`（`src/lib/agent/core.ts`）

```
PROJECT_ROOT = process.cwd()   // 作为每次调用的 cwd，让 SDK 能加载本仓库自己的
                                // .claude/CLAUDE.md 和 .claude/skills/
```

`runAgentTurn(prompt, options)` 调用 SDK 的 `query({ prompt, options })`。关键点：

- 这是"**每个 HTTP 请求对应一次一次性的 SDK 调用**"的模型——不是长连接、不是常驻进程里的多轮状态机。SDK 会 spawn 或复用本机的 Claude Code CLI 子进程，"蹭"用户本机已登录的订阅账号。
- 多轮对话的状态**不存在这个 Node 进程里**，而是活在 Claude Code CLI 自己的本地会话存储里（"each call is a short-lived subprocess, so multi-turn state lives in the CLI's own on-disk session store, not in this Node process" —— `core.ts` 原文注释）。续接靠传 `options.resume = sessionId`；应用自己的数据库/前端状态，**只存这个不透明的 sessionId 字符串**，从不在本地重放消息历史。
- 并发：由于每次调用是独立子进程、以 `sessionId` 区分，不同 session 之间天然隔离；但代码里**没有对同一个 sessionId 的并发请求做互斥/排队**——因为这是单用户本地工具，默认不会有这种竞态场景。
- 错误处理：整个 async generator 消费过程包在 try/catch 里，把子进程层面的异常（鉴权失败、速率限制、崩溃）统一转成 `{ isError: true }`，保证 API 路由永远能返回合法 JSON，不会抛出未处理的异常。
- `permissionMode: "default"` 在每个业务模块里都显式设置——因为这是个无人值守的后端调用，没有 UI 能弹出权限确认框，所有工具调用的允许/拒绝必须完全靠 `canUseTool` 用代码判断完，见下节。

### 5.2 各业务模块如何在 `core.ts` 之上组合

| 模块 | 用途 | system prompt | skills 白名单 | 工具白名单（canUseTool） |
|---|---|---|---|---|
| `assistant.ts` | 悬浮助手，改 `.claude/` 下的文件 | Claude Code 官方 preset + 追加说明 | 不设（靠 `settingSources` 让它能发现所有 skill） | `Read/Write/Edit`（路径必须在 `.claude/` 内）+ 自定义 MCP 工具 `delete_claude_file` |
| `typstServerCompile.ts` / `typstOutput.ts` | 服务端 Typst 编译与文本清理 | 不涉及 SDK | — | — |


### 5.3 `canUseTool`：为什么必须存在

这是全项目最重要的一条安全注释(最初写在已删除的 `resumeGen.ts` 里;已删除的 `starq.ts` 里也有过简短版本,现在只剩 `assistant.ts` 用 Agent SDK)：

> `tools`/`allowedTools` 只能限制 Claude Code **自带**的工具，**限制不了**通过 `settingSources` 继承进来的 MCP server 工具。曾经实测过：只设了 `tools: ["WebFetch", "Skill"]`、没设 `canUseTool` 的情况下，一次真实的生成调用直接调用了 `mcp__claude_ai_Google_Drive__create_file`，试图把简历写进用户真实的 Google Drive——而这和这个"窄用途" session 完全无关，本不该能碰到。

因此每个业务模块都自己实现一个**默认拒绝（default-deny）的白名单** `canUseTool`，而不是尝试去"拉黑"所有已知的 MCP server——因为用户以后新装的任何 MCP 集成，若不用默认拒绝的思路，都会被无声地暴露给这些窄用途 session。具体范围见上表最后一列。

### 5.4 skills 白名单机制

`skills: string[]` 是 SDK 提供的选项，用来限定这次 session 只能"看到"并通过 `Skill` 工具调用列出的这几个技能——不是"user 全局的 `~/.claude/skills`"或"Claude Code 自带技能"，而是精确限定到这个工具自己 `.claude/skills/` 下的、和当前任务相关的那几份。(旧的经历蒸馏曾用它限定到三份提取技能;)`assistant.ts` 不设这个选项，因为它本身的职责就是管理 `.claude/skills/` 目录，需要能发现全部技能。

`/api/assistant/mentionables` 路由则是**完全独立**的另一套逻辑：直接扫描磁盘上 `.claude/skills/` 目录（同时支持 `<name>/SKILL.md` 目录型和 `<name>.md` 扁平型两种布局），给悬浮助手的 `@` 自动补全提供候选列表——它和上面 SDK 的 `skills` 白名单没有直接关系，只是恰好都在读同一个目录。

## 6. Typst 编译：为什么客户端和服务端各有一套

| | 客户端 (`src/lib/typstClient.ts`) | 服务端 (`src/lib/agent/typstServerCompile.ts`) |
|---|---|---|
| 运行环境 | 浏览器（`"use client"`） | Node（API 路由内） |
| wasm 来源 | 静态文件 `/typst/*.wasm`（`postinstall` 拷贝进 `public/typst/`） | 直接从 `node_modules/@myriaddreamin/...` 磁盘路径读取 |
| `@preview/...` 包解析 | 通过 `TypstSnippet.fetchPackageRegistry()`，走浏览器原生 `fetch` | 用 `execFileSync` **同步**调用 `curl` —— 原因见下 |
| 用途 | `/generate`、`/templates`、`/resumes` 里 `TypstPreview` 组件的实时预览；客户端触发的 PDF 下载/上传 | 生成任务的 `compile_document` 工具和运行后的终稿编译(经 `src/lib/agent/typstCheck.ts` 注入)——这些都跑在没有浏览器/DOM 的 API 路由里，需要程序化地拿到页数/填充率这类度量 |

**为什么服务端解包用同步 `curl` 而不是 `fetch`**：源码注释解释——Typst 编译器的 `PackageRegistry.resolve` 回调是从 wasm 模块内部**同步**调用的，而原生 `fetch` 永远是异步的，没法直接塞进这个同步回调里，所以退而求其次用 `execFileSync` 跑一个子进程 `curl`。

服务端编译器额外提供了几个客户端没有的度量函数：
- `countBodyChars`：字数代理指标(`compile_document` 返回的 `charCount`)；
- `insertAutoHeightOverride` + `measureAutoHeight`：在模板声明之后插入 `#set page(height: auto)`，无视原本的分页限制，测出内容**真实**需要多高（哪怕已经溢出了原本的一页）；

## 7. PDF 存储

`src/app/api/resumes/[id]/pdf/route.ts`：

- `PUT`：接收客户端已经编译好的 PDF 原始字节（`ArrayBuffer`），写入 `storage/resumes/<id>.pdf`，并把这个绝对路径记录进 `GeneratedResume.pdfPath`。
- `GET`：按 `pdfPath` 读文件，以 `application/pdf` 流式返回，`Content-Disposition` 里的文件名固定写死成 `"resume.pdf"`——因为这个响应头的 `filename=` 只能是 Latin-1/ByteString，没法直接放中文标签。
- 删除一条历史简历时会尝试 `unlink` 对应的 PDF 文件（best-effort，失败也不影响数据库记录的删除）。

## 8. 自动收敛算法(已删除)

旧流程里服务端的"编译 → 打分 → 自动再追问最多 3 轮 → 取最好的一轮"循环(`autoConverge.ts`)已删除。现在"编译 → 看页数和填充率 → 修改"发生在 `generate-resume` 任务内部,篇幅要求由 knowledge `resume-one-page-fitting` 给出,见第 5 节。

## 9. 模板脱敏

- **脱敏**（`templateSanitize.ts`）：`get_template` 工具在把模板源码交给模型之前，用正则把形如 `#let name = "..."` 这类变量绑定，按变量名（`name/fullname/author`、`email/mail`、`phone/tel/mobile`、`location/address`、`github`、`linkedin`、`website/homepage/portfolio/twitter`）机械替换成当前登录用户的真实个人信息（或置空）。做这一层的原因：用户经常会拿一份"已经填过别人真实信息"的模板直接用，而"每次都指望模型自己记得要把这些替换掉"在实测中不够可靠，所以加了这层确定性的兜底，不完全依赖 prompt。

## 10. 未保存修改（unsaved changes）检测机制

完整实现在 `src/lib/unsavedChanges.tsx`。

**整体设计**：全局只有**一个** `UnsavedChangesContext`（`{isDirty, setDirty}`），而不是每个页面各自维护一份——原因是"同一时间只会有一个页面挂载着（普通的路由跳转会先卸载上一个页面），所以一个共享的全局标志位就够用了"（源码注释原话）。

**页面怎么上报"脏"状态**：每个页面自己算出一个 `isDirty` 布尔值，通过 `useReportDirty(isDirty)` 这个 hook 上报——内部是一个 `useEffect`，值变化时调用 `setDirty(isDirty)`，**组件卸载时无条件调用 `setDirty(false)`**（防止离开页面时忘记清掉标志位）。

**四个页面各自怎么算 `isDirty`（写法并不统一，取决于该页面状态的形状）**：

| 页面 | 判断方式 |
|---|---|
| `/generate` | `typstSource !== "" && typstSource !== savedTypstSnapshot` —— 纯字符串比较，且显式排除"还没生成过、初始空字符串"这种假阳性 |
| `/templates` | `name !== savedSnapshot.name \|\| source !== savedSnapshot.source` —— 对一个 `{name, source}` 快照对象逐字段比较 |
| `/profile` | `!loading && JSON.stringify(profile) !== JSON.stringify(savedSnapshot)` —— 整个对象 `JSON.stringify` 后比较，用 `!loading` 防止首次拉取数据完成前被误判为"脏" |
| `/experience` | `JSON.stringify(current) !== JSON.stringify(savedSnapshot)` —— 和 `/profile` 同样的整体 JSON 比较写法 |

**实际拦截行为分两层**：

1. **整页刷新/关闭/地址栏跳转**：`UnsavedChangesProvider` 挂了一个真正的 `window.addEventListener("beforeunload", ...)`——`isDirty` 为真时 `preventDefault()` 并把 `e.returnValue` 设成空字符串（浏览器会自己展示统一措辞的确认框，弹窗文案本身是各浏览器自己控制的，不受这里传的字符串内容影响，这里只是 Chrome 要求必须赋值这个字段）。
2. **应用内的客户端路由跳转**：**没有**在路由层面做拦截（没有包一层 `router.push`，也没有用 Next.js 的导航守卫钩子）。而是纯手工的"context + `confirm()`"模式——`NavBar.tsx` 里的 `go(href)` 函数在真正调用 `router.push(href)` 之前，先读一次 `useUnsavedChanges()` 里的 `isDirty`，是的话弹 `confirm(UNSAVED_CHANGES_MESSAGE)`，用户点取消就 `return` 不跳转。这**只覆盖通过 `NavBar` 自身按钮发起的跳转**（不过目前全站的导航入口确实也只有 `NavBar`）。各页面自己内部的"危险操作"（切换到别的模板/经历、发起重新生成）也各自在触发前手动 `confirm()` 同一句提示语，属于同一套模式的局部复用，不是自动生效的。

`UNSAVED_CHANGES_MESSAGE` 是写死的中文字符串：`"有未保存的修改，离开后将会丢失，确定要离开吗？"`。

## 11. 其它值得记录的机制

**Session ID 存哪：数据库列 vs. localStorage**——`Experience.sessionId`、`GeneratedResume.sessionId` 是数据库字段，当初因为这两类对话都绑定着一条具体的、永久的数据记录（某条经历的蒸馏对话、某份简历的定制对话）。生成简历和经历蒸馏迁到自建框架后都不再读写这两列（对话本身随记录存在 `chatHistory` 里，每次请求由页面带上），列保留到阶段 6 清理。悬浮助手则相反——它不属于任何一条具体数据，是一个跨页面的全局小工具，所以它的 `{sessionId, messages}` 存在浏览器 `localStorage`（key: `resume-agent:assistant-drawer`），另外还单独存了一个 `resume-agent:assistant-drawer-y` 记录它被拖拽到的垂直位置。

**Typst 语法高亮**（`src/lib/typstLanguage.ts`）——明确是一个轻量的手写 tokenizer，不是完整语法解析：基于 `@codemirror/language` 的 `StreamLanguage.define`，状态只跟踪"是否在块注释里"这一个标志位。能识别：块/行注释、行首 `=` 开头的标题、字符串、`$...$` 数学（不处理嵌套 `$`）、`` `代码` `` raw span、`<label>`、`@citation`、`#`（代码模式入口，标成 keyword）、带 Typst 单位后缀的数字（`pt/em/cm/mm/in/fr/deg/rad/%`）、固定关键字集合（`let/set/show/import/include/if/else/for/while/return/break/continue/in/not/and/or/none/auto/true/false/as/context`），以及 `*粗体*`/`_斜体_`。源码自己的注释也承认"不是完整语法，只是刚好够让模板编辑器可读"。

**深色模式检测**（`src/lib/useIsDarkMode.ts`）——纯靠 `window.matchMedia("(prefers-color-scheme: dark)")`，挂载时读一次、之后监听 `change` 事件保持同步；**没有**手动切换按钮，也不往 `<html>` 上加/删 class。`TypstPreview`、CodeMirror 实例这类不方便用 Tailwind `dark:` 类名的地方，直接用这个 hook 返回的布尔值选主题；页面里其它普通元素仍然走 Tailwind 自己的 `dark:` 变体（同样是跟随系统的 `prefers-color-scheme`，没有引入 `next-themes` 之类的库）。

**错误处理约定**——服务端 `src/lib/apiError.ts` 的 `errorResponse(err)`：`ZodError` 转成 `{error: "Invalid request", issues}`、400；其它一律 `{error: message}`、500——保证 API 路由永远返回合法 JSON，不会让 Next.js 默认的 HTML/空响应漏到前端。客户端 `src/lib/apiClient.ts` 的 `parseJsonResponse` 先读成文本再 `JSON.parse`，解析失败或 `!res.ok` 时统一抛出可捕获的 `ApiError`（尽量带上服务端返回的 `error` 字段作为消息），所有 `apiGet/apiPost/apiPut/apiDelete/apiPutBinary` 调用方都可以用 `err instanceof ApiError` 判断是不是一个"预期内"的业务错误。

## 12. 测试与部署

- 单元测试用 `vitest`,测试文件 `<name>.test.ts` 与被测文件同目录;模型、网络、磁盘、时钟全部用注入的假实现,不调用真实模型。`npm run check` 依次跑类型检查、lint 和测试。
- 部署形态：本机 `next dev`（开发）或 `next build && next start`（生产模式，但仍是本机单进程），不是为多用户/云端部署设计的——没有鉴权、没有按用户隔离数据。
- 另外也以全局 npm 包的形式发布（`npm install -g resume-agent`）——具体怎么打包见下面第 13 节。

## 13. npm CLI 打包

`resume-agent` 除了跑源码，还基于同一份代码打包成了一个开箱即用的 npm CLI。几个关键点：

- **`bin/resume-agent.js`**（`package.json` 的 `bin` 字段指向它）是 npm 链接到 `PATH` 上的入口。每次启动都会：定位/首次创建 `~/.resume-agent/`（内含 `~/.resume-agent/storage/resumes/`）、把 `DATABASE_URL` 和 `RESUME_STORAGE_DIR` 这两个环境变量指到这里、检查是否需要跑迁移（见下一条），然后对着包里自带的 `.next` 构建产物启动 `next start`，并自动打开默认浏览器。
- **迁移检查现在靠一个标记文件（`~/.resume-agent/.last-migration`）在没有变化时直接跳过，而不是每次启动都无条件跑一遍**。`prisma migrate deploy` 本身重复跑是安全的（只会应用还没被记录为"已应用"的迁移，绝不会 drop/reset/diff 任何东西——这也是 CI/CD 每次部署都在跑的同一条命令，它本身不会导致数据丢失），但每次启动都要重新拉起 Prisma CLI 子进程、加载它的 bundle、连接数据库、比对迁移记录表，哪怕根本没有新迁移要跑也要花这些时间——对一个本该秒开的本地小工具来说这个延迟很明显。`latestMigrationName()` 直接读 `prisma/migrations/` 目录里最新的文件夹名字（不需要拉子进程），跟标记文件比对；两者一致就直接从 `runMigrations()` 返回。标记文件比对的是迁移目录的**实际内容**（不是简单的"是否迁移过"布尔值），所以新版本 `resume-agent` 带来的新迁移仍然会被自动识别到；而且这个标记只会在 `migrate deploy` 真正成功退出**之后**才写入，所以一次失败或被中断的迁移永远不可能让标记文件谎称"已经迁移过"。（已知但没有特意处理的边界情况：如果用户手动把 `~/.resume-agent/dev.db` 换成一份更旧的备份，标记文件依然会显示"已是最新"，即使换上去的这份数据库实际上落后——对一个单用户本地工具来说这是可以接受的取舍，这里没有专门去解决它。）
- **为什么要把 spawn 出来的 server 进程的 `cwd` 强行钉死在包根目录**：`next start <dir>` 并**不会** `process.chdir()`——它只是把 `<dir>` 用来定位构建产物，不影响进程本身的当前目录。如果不显式在 `spawn()` 时传 `cwd: PACKAGE_ROOT`，这个 server 进程就会继承用户敲 `resume-agent` 命令时所在的那个目录，而 `src/lib/agent/core.ts` 里的 `PROJECT_ROOT = process.cwd()` 就会指向错误的地方——结果是**默默地**找不到 `.claude/CLAUDE.md`/`.claude/skills/`（不会报错崩溃，只是所有 AI 功能都会丢失行为定制，退化成通用回答）。这是 v0.1.0 首次发布之后才发现的真实 bug，修复方式就是在 `bin/resume-agent.js` 的 `spawn()` 调用里加上 `cwd` 选项。
- **`RESUME_STORAGE_DIR`**：`src/app/api/resumes/[id]/pdf/route.ts` 里的 `STORAGE_DIR` 现在会读这个环境变量（读不到时退回旧的、相对 `process.cwd()` 的路径，兼容本地 `npm run dev`），这样已保存简历的 PDF 就会稳定落在 `~/.resume-agent/` 这个固定目录，不管用户在哪个目录敲的命令——这一处也是在同一次 v0.1.0 发布之后才补上的，原因和上一条一样：这段代码原本是按"cwd 就是仓库根目录"这个假设写的，一旦这个应用能以装好的 CLI 形式从任意目录启动，这个假设就不再成立了。
- **`package.json` 的 `files` 字段**精确控制打包进 tarball 的内容：`bin`、一份**生产环境**的 `.next` 构建产物（显式排除了 `.next/dev` 和 `.next/cache`，原因见下一条）、`prisma`（迁移文件 + schema）、`public`（Typst 的 wasm 二进制）、`scripts`、生成好的 `src/generated/prisma` client、内置 skill 目录 `skills`(排除 `skills/generated`),以及 `.claude/CLAUDE.md` + `.claude/skills`（但故意**不**包含 `.claude/settings.json`——那是仓库本地的 worktree 隔离开发配置，对终端用户没有意义）。
- **`prepublishOnly`: `rm -rf .next && next build && prisma generate`**——保证每次发布前都是一次干净的生产构建、Prisma Client 也是现生成的，这样本地残留的 `.next`（比如里面还留着 `next dev`/Turbopack 的开发缓存）就不可能混进发布包里。加上这一条的起因是：第一次 `npm pack` 生成了一个 **336 MB** 的 tarball——光是 `.next/dev/cache`（Turbopack 的持久化开发缓存）就占了未压缩内容约 530 MB 里的约 407 MB；靠 `files` 字段排除掉 `.next/dev` 和 `.next/cache` 之后，`.next` 真正的体积降到了约 22 MB（也就是真实的 `.next/server`/`.next/static`/`.next/build` 生产产物）。
- **`prisma.config.ts` 必须一起发布，而且要显式指定路径**：这个项目 `schema.prisma` 里的 `datasource db { }` 块故意没有写 `url`——在 Prisma 7 下，datasource 的 URL 完全是从 `prisma.config.ts` 的 `defineConfig({ datasource: { url: env("DATABASE_URL") } })` 里读的。`prisma.config.ts` 放在仓库根目录，不在 `files` 字段原本列出的任何一个路径下，所以 v0.1.0 发布时根本没把它打进去——结果是所有平台（不分 Windows/macOS/Linux）上 `prisma migrate deploy` 都会报错 `The datasource.url property is required in your Prisma config file`。修复方式：把 `prisma.config.ts` 加进 `files`，并且让 `bin/resume-agent.js` 在跑 `migrate deploy` 子进程时显式传 `--config <绝对路径>`，而不是依赖 Prisma 基于 cwd 的自动发现。
- **npm 发布时会无条件剔除包里任何一个名字叫 `node_modules` 的目录——不管在哪一层，也不管 `files` 字段怎么写。** Next.js 16 把 `next dev` 和 `next build` 的默认打包器都换成了 Turbopack。Turbopack 的生产构建会把一些没法直接打进 JS chunk 的依赖（原生插件如 `better-sqlite3`，以及 `@prisma/client`）单独 trace 出来，物理复制一份到 `.next/node_modules/<内容哈希>/`，编译产物里用这个哈希名去 `require()` 它，靠 Node 正常的 `node_modules` 查找规则把这个目录当成 requiring chunk 的祖先目录去找到。由于 `files` 字段根本压不住 npm 这条硬编码的 `node_modules` 排除规则，`.next/node_modules` 会在每次发布时被无声剔除——不管 `files` 怎么写都没用——结果是服务一收到第一个碰数据库的请求就崩，报 `Cannot find module '<哈希名>'`。同样是所有平台都会中招，也是先从一位 Windows 用户的报告里发现的。
  - **试过但放弃了的方案——用 `--webpack` 构建**：Next 16 保留了 `--webpack` 这个显式退出选项，官方 `serverExternalPackages` 文档也说 `better-sqlite3`/`@prisma/client` 这类包本该走普通的、不改名的原生 `require()`——看起来能从根上绕开整个"哈希改名复制"的问题。这个方案真的发布过一次（v0.1.2），结果捅出了一个**更严重**的问题：Prisma 生成的 `src/generated/prisma/client.ts` 用 `path.dirname(fileURLToPath(import.meta.url))` 来算自己的 `__dirname`，而 webpack 在编译成 CommonJS 输出时，会把 `import.meta.url` **静态替换成构建那一刻算出来的字面绝对路径**，而不是像真正的 ESM 那样在运行时动态解析。结果就是把**维护者自己本机**的绝对路径（比如 `/Users/.../resume-agent/src/generated/prisma/client.ts`）硬编码进了发出去的构建产物里。在构建它的那台机器上跑，怎么测都是好的（硬编码的路径碰巧就是对的），只有装到**别的机器**上才会炸——第一次是被一位 Windows 用户的 `TypeError: File URL path must be absolute`（`ERR_INVALID_FILE_URL_PATH`）报出来的，这正是 Node 在 Windows 上对 `fileURLToPath` 的校验逻辑，拒绝了一个没有盘符的类 Unix 路径。已经回退；`prepublishOnly` 改回了普通的 `next build`（Turbopack）。
  - **第二次尝试——把符号链接解引用，而不是单纯改名字**：最早那版"改名搬走 / 启动时搬回"的方案，其实一直都是坏的，只是纯文件系统层面的改名测试完全测不出来：`.next/node_modules/` 下那些哈希命名的条目（`better-sqlite3-<哈希>`、`@prisma/client-<哈希>`）本身就是**指向真实顶层 `node_modules/` 的符号链接**（Turbopack 特意这么做是为了不在磁盘上重复存一份体积不小的原生二进制文件），不是真实拷贝。单纯改名只是挪动了这个符号链接本身——它还是会解析到 `node_modules/` 里面去，而 npm 打包时排除的判断依据是**解析后的路径**里有没有 `node_modules` 这一段，不只是看顶层目录字面上叫不叫这个名字。改成 `scripts/relocate-next-native-deps.mjs` 用 `fs.cpSync(from, to, { recursive: true, dereference: true })`——跟随符号链接、拷贝真实内容——而不是 `fs.renameSync`。端到端验证过（`npm pack`、装到一个临时 `--prefix`、用伪造的 `$HOME` 和仓库外的 cwd 启动、挨个访问所有路由都是干净的 200），发布成了 v0.1.3。
  - **v0.1.3 照样在 Windows 上炸了——因为同一台机器、同一个操作系统的验证，天生就测不出跨操作系统的问题**：`better-sqlite3` 自带一个编译好的原生 `.node` 二进制文件，是绑定特定操作系统/架构的。解引用符号链接，拷贝的其实是**维护者自己这台机器编译出来的二进制文件**——这个仓库就是一份 macOS 的二进制。它在 macOS 上跑得好好的（上面那次"端到端验证"能测到的也就只有维护者自己这台 Mac），换了别的平台就必炸——在 Windows 上报的是 `Invalid \`prisma.personalInfo.findFirst()\` invocation: ...\better_sqlite3.node is not a valid Win32 application`，操作系统加载器层面的报错。这里的教训是：一次端到端安装测试的可信度，取决于它实际跑过多少台**不一样**的机器——当你发布的东西本身就是"因平台而异"的产物时，"在一个平台上真刀真枪验证过"不等于"跨平台安全"。
  - **真正正确的修法——不拷贝任何文件内容，只发一份映射表**：`better-sqlite3` 和 `@prisma/client`本来就是 `resume-agent` 的真实依赖——正常 `npm install` 本来就会给装它的这台机器拉一份**平台正确**的版本，装进它自己的 `node_modules/` 里。唯一的问题，从头到尾都只是编译产物在找一个 Node 自己解析不出来的哈希名字而已。所以现在 `scripts/relocate-next-native-deps.mjs` 完全不再拷贝任何二进制内容：遍历 `.next/node_modules/`，用 `fs.realpathSync` 把每个符号链接解析出真实指向，把"哈希名 → 真实包路径"这个映射（比如 `{"better-sqlite3-<哈希>": "better-sqlite3", "@prisma/client-<哈希>": "@prisma/client"}`）记录进一个很小的 `.next/vendor-map.json` 文件，然后把 `.next/node_modules/` 整个删掉（反正 npm 也会把它剔除）。`bin/resume-agent.js` 的 `ensureNativeVendorModules()` 在首次启动时读这份映射表，直接创建一个新的符号链接（`fs.symlinkSync`，Windows 上用 `'junction'` 类型以免需要管理员权限），从哈希路径指向 `<包根目录>/node_modules/<真实包>`——也就是这台机器自己、本来就已经装对了平台的那一份。顺带的好处是发布包体积也降回了大约 16.8MB（压缩后，比 v0.1.3 的约 48.5MB 小很多），因为不再重复拷贝任何东西。用和之前一样的端到端安装方法重新验证过（确认整套机制本身没问题），也直接检查过 macOS 上生成的符号链接确实指向本机真实的 `node_modules/better-sqlite3` 而不是任何拷贝内容——真正的"跨平台"这个结论，靠的是这套方案已经完全交给 npm 自己去处理每台机器的原生模块安装了，而不是靠在 Windows 上真的跑过一遍。

## 14. 已知的技术债 / 值得关注的点

- `serialize()`（JSON 字段反序列化 helper）在 `src/app/api/resumes/route.ts` 和 `src/app/api/resumes/[id]/route.ts` 里各自复制了一份，没有抽到公共模块。
- 同一个 `sessionId` 理论上可能被并发请求同时续接（比如用户手快连点两次"重新生成"），代码里没有互斥保护——单用户场景下概率低，但不是完全不可能触发。
