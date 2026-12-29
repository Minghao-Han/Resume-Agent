# Resume Agent

一个个人、纯本地使用的简历定制工具。维护一份可复用的工作/项目经历素材库，通过和 AI 对话把它蒸馏成结构化、可量化的简历亮点，再针对某个具体的岗位 JD 生成一份 Typst 简历。生成时 AI 先把流程拆成几个任务再逐个执行,页面上实时显示每个任务的进度;生成后可以继续用对话修改。篇幅要求(内置做法是压到恰好一页、填满空白)写在 skill 文件里,可以改。

全程在你自己的机器上运行，数据存在本地 SQLite 数据库里。没有账号系统，也不支持多用户——原因见 [`docs/technical-doc.cn.md`](./docs/technical-doc.cn.md#1-项目定位)。

(English version: [`README.md`](./README.md)。)

## 快速开始

### 方式 A —— 通过 npm 安装（推荐）

[`resume-agent`](https://www.npmjs.com/package/resume-agent) 已经发布到 npm，是一个开箱即用的 CLI：

```bash
npm install -g resume-agent
resume-agent
```

就这么简单。首次运行会自动创建 `~/.resume-agent/`（SQLite 数据库和保存的 PDF 都存在这里，跟你在哪个目录下敲这条命令无关）、自动应用数据库迁移、启动服务，并自动打开浏览器访问 `http://localhost:6235`。`Ctrl+C` 停止。想换端口/监听地址：`PORT=4000 HOST=0.0.0.0 resume-agent`。

第一次打开后先到「设置」页填好模型配置——见下方"关于访问模型"。

### 方式 B —— 从源码运行（用于开发/贡献代码）

```bash
git clone https://github.com/Minghao-Han/Resume-Agent.git
cd Resume-Agent

# 1. 安装依赖（postinstall 会把 Typst 的 wasm 文件拷到 public/typst/ 下）
npm install

# 2. 指定本地 SQLite 数据库
echo 'DATABASE_URL="file:./dev.db"' > .env

# 3. 应用迁移、创建 dev.db、生成 Prisma Client
npx prisma migrate dev
npx prisma generate   # schema.prisma 有改动、或 src/generated/prisma/ 缺失/过期时
                       # （该目录已被 gitignore）请重新执行这一步

# 4. 启动
npm run dev        # 开发模式，http://localhost:6235
# 或
npm run build && npm run start   # 生产模式，同样只在本机运行
```

### 关于访问模型

| 功能 | 用的模型 | 需要你做什么 |
|---|---|---|
| 生成简历(含对话修改)、经历蒸馏、助手 | 「设置」页里配置的、任何兼容 OpenAI 接口的模型 | 在「设置」页填接口地址(可留空)、API 密钥和快速/标准/强三档模型名,保存后点「测试连接」。配置存在数据目录的 `.env` 文件里(安装版是 `~/.resume-agent/.env`,源码运行是仓库根目录的 `.env`),保存后立即生效。不需要 Claude Code CLI |

### 可选:使用 Turso 远程数据库

默认用本地 SQLite 文件。在数据目录的 `.env` 里(或「设置」页的「数据库」一节)填上下面两项就改连 [Turso](https://turso.tech),不填就和以前完全一样:

| `.env` 键 | 含义 |
|---|---|
| `TURSO_DATABASE_URL` | Turso 地址,`libsql://`、`https://` 或 `wss://` 开头;为空 = 用本地文件(`DATABASE_URL`) |
| `TURSO_AUTH_TOKEN` | Turso 令牌,只存在 `.env` 里,不会显示或返回给浏览器 |

`resume-agent` 启动时会自动给 Turso 应用缺少的迁移(`prisma migrate deploy` 不支持 libSQL 远程库,用的是应用自带的迁移运行器);源码运行时在「设置」页点「应用数据库结构」。「把本地数据复制到 Turso」只在远程所有表都为空时执行,不会改动本地文件。详见 [`docs/design/backend/database.md`](./docs/design/backend/database.md)。

**建议的初次使用流程**：设置 → 模板编辑 → 个人信息 → 经历蒸馏 → 生成简历（并保存）→ 在历史简历中查看/修改。完整说明见 [`docs/user-manual.cn.md`](./docs/user-manual.cn.md)。

## 架构速览

Next.js（App Router）+ Prisma/SQLite。简历生成、经历蒸馏和助手都跑在项目自己实现的 agent 框架上(`src/lib/framework/`,通过 `openai` 包调用任何兼容 OpenAI 的接口);项目已不再使用 Claude Agent SDK。

```
浏览器（客户端组件）
   │  src/lib/apiClient.ts;生成页和经历页用 src/lib/generateClient.ts 读 SSE
   ▼
src/app/api/*                 路由处理器（Zod 校验入参）
   │                              │
   │                              ├─► src/lib/agent/generateHandler.ts → resumeWorkflow.ts
   │                              ├─► src/lib/agent/distillHandler.ts → distillWorkflow.ts
   │                              ├─► src/lib/agent/assistantHandler.ts → assistantWorkflow.ts
   │                              │     └─► src/lib/framework/  规划 → 解析 skill → 调度 → 每个任务 ReAct
   │                              │           (经历蒸馏和助手是单任务运行)  工具:src/lib/agent/tools/   skill:skills/
   ▼
Prisma（better-sqlite3 adapter）──► dev.db（SQLite）
                                       + 磁盘上的 storage/resumes/*.pdf
```

- **页面**（`src/app/{experience,generate,resumes,templates,profile,settings}`）：设置 → 模板编辑 → 个人信息 → 经历蒸馏 → 生成简历 → 历史简历，另外还有一个全局的"助手"抽屉（点导航栏右侧的"助手"按钮打开），它通过对话查看和修改应用自己的 skill(`skills/`,安装版是数据目录里的用户 skill),而不是应用数据。
- **简历生成**:自然语言写的流程(`skills/resume-generation/SKILL.md`)由模型拆成带依赖的任务,确定性的调度器并发执行,每个任务按自己 step skill 的工具白名单以 ReAct 方式运行;过程以 SSE 实时推给生成页。篇幅、bullet 的产生方式都写在 `skills/` 的文件里,定制方法见 `skills/README.md`。设计见 [`docs/design/backend/agent-framework.md`](./docs/design/backend/agent-framework.md)。
- **经历蒸馏**:每轮提取或对话是 step skill `skills/extract-highlights` 的一次单任务运行,用「设置」页配置的模型,过程以 SSE 实时推给经历页。
- **助手**:每轮是 step skill `skills/assistant` 的一次单任务运行,用只属于它的四个 skill 工具(`src/lib/agent/tools/skillAdminTools.ts`:列出、读取、写入、删除 skill;写入前按加载规则检查,路径安全在代码里把守),过程以 SSE 实时推给抽屉。其他流程拿不到这些工具。
- **Typst 编译**故意分了两套：客户端一套（`src/lib/typstClient.ts`，浏览器里跑 WASM）负责编辑器的实时预览；服务端一套（`src/lib/agent/typstServerCompile.ts`）给生成任务的编译工具 `compile_document` 用,程序化地量出页数和填充率。
- **数据**：6 个 Prisma 模型（`PersonalInfo`、`Education`、`Experience`、`Highlight`、`ResumeTemplate`、`GeneratedResume`）存在 SQLite 里；数组/对象类型的字段都以 JSON 字符串形式存储。

完整的架构、数据模型和实现细节（包括未保存修改检测机制是怎么做的）见 [`docs/technical-doc.cn.md`](./docs/technical-doc.cn.md)；逐功能的完整使用说明见 [`docs/user-manual.cn.md`](./docs/user-manual.cn.md)。
