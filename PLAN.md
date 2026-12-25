# PLAN

高层计划。每个模块的细节在 `docs/design/` 下的设计文档里。

## 目标

把应用里的 LLM 调用从 Claude Agent SDK 换成自研的 agent 框架(HTTP 调用,OpenAI SDK),并把简历生成改成"规划 → 图调度 → 每个任务 ReAct 执行"的工作流。同时借此学习 agent 框架的组成。

## 阶段

一次只做一个阶段。每个阶段开始前先写(或更新)它的设计文档。

| # | 阶段 | 产出 | 设计文档 |
|---|---|---|---|
| 2 | 框架核心 | 模型调用、工具、skill 加载、ReAct、规划、skill 解析、调度器、结果表、事件流与日志(已完成) | `docs/design/backend/agent-framework.md` |
| 3 | 简历生成迁移 | `/api/resume/generate` 走新框架,生成页用 SSE 实时显示进度并支持对话修改;设置页面;内置 skill 放在 `skills/`;删除模板分析功能及其数据;删除旧的生成实现(已完成) | 同上(第 5.5、9、10 节);`docs/design/frontend.md` |
| 4 | 经历提炼迁移 | `/api/experience/distill` 走新框架:每轮对话是 step skill `extract-highlights` 的一次单任务运行(HTTP 调用设置页配置的模型),经历页用 SSE 实时显示进度;提取类 knowledge 放进 `skills/`;删除 `starq.ts` 和清空会话接口(已完成) | `docs/design/backend/agent-framework.md`(第 7.8、7.9、10 节);`docs/design/frontend.md` 第 8 节 |
| 5 | 工具暴露为 MCP server | 同一批工具可被外部 MCP 客户端调用 | 待写 |
| 6 | 助手抽屉迁移并移除 Agent SDK | `/api/assistant` 走新框架:每轮是 step skill `assistant` 的一次单任务运行,用只给它的四个 skill 工具(另一个注册表)查看、修改、删除 `skills/` 下的 skill,抽屉用 SSE 显示进度;删除 `core.ts`、`assistant.ts`、新会话接口、`.claude/skills/` 和 `@anthropic-ai/claude-agent-sdk`(已完成) | `docs/design/backend/agent-framework.md`(第 7.10、10 节);`docs/design/frontend.md` 第 9 节 |
| 7 | 端到端测试 | 用真实模型跑核心路径(生成一份简历、继续修改一次),核对能编译、无编造 | 待写 |

## 跨模块约定

- 框架代码(`src/lib/framework/`)不含任何简历业务知识;简历相关的工具和 skill 放在框架之外。
- 所有请求体和所有 LLM 输出都用 zod 校验。
- 调度是确定性代码,不由 LLM 决定执行顺序。
- 不保留新旧并存:某条流程迁移时,同一步删除它的旧实现和冲突的界面。
- 开发全程用单元测试(外部依赖全部 mock,先写测试);消耗真实 token 的端到端测试放在最后,只跑核心路径。
- 实现计划放在 `docs/superpowers/plans/`,一个阶段一份。
- 新增依赖只有 `openai`,开发依赖只有 `vitest`(均已获同意)。其他依赖需先询问。
- 所有 skill 放在独立的 `skills/` 目录,不放 `.claude/`。
- 篇幅要求(如压到一页)是 skill 里的配置,代码不写死。
- bullet 怎么产生等做法由 skill 文件固定,不由模型在运行时选择;模型可用的工具不能修改 skill。唯一例外是助手抽屉(owner 裁定 D6):它的 skill 工具只在助手自己的运行里有。
- 设计文档先只写中文,开发结束后补英文版。
- 模型配置由设置页面写入数据目录的 `.env` 文件。
- 模板分析功能已整体删除(owner 决定)。
- 数据库可选用远程 Turso(libSQL):`.env` 或设置页填了 `TURSO_DATABASE_URL` 就连 Turso,没填就和以前一样用本地文件;远程结构由自带的迁移运行器应用,可把本地数据复制到空的 Turso 库(owner 同意新增依赖 `@prisma/adapter-libsql`)。见 `docs/design/backend/database.md`。

## 不做

- 跨简历的长期记忆、语义检索。
- 多 agent 协作。
- 执行过程中向用户提问或等待确认。
- 网络搜索(只抓取给定的 JD 链接)。
- Word 等其他输出格式(只在编译工具的接口上预留格式参数)。
