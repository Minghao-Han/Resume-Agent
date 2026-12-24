# Agent 框架与简历生成工作流

状态:待审阅。覆盖 `PLAN.md` 的阶段 2(框架核心)和阶段 3(简历生成迁移)。

标注为 **[我的判断]** 的条目是 Claude 补充的,不是用户明确说过的,审阅时请重点看。

## 1. 意图

现状:简历生成是对 Claude Agent SDK 的一次结构化调用,外加代码驱动的重试(`autoConverge.ts`)。它绑定 Claude Code CLI 和 Claude 模型,流程写死在代码里,过程对用户不可见。

要做的事:自己实现一个小型 agent 框架,用它重做简历生成。

为什么:用户想借这个项目学习 agent 框架是怎么构成的(大脑、手脚、记忆、主见),同时获得换模型的自由,以及用自然语言改流程的能力。

## 2. 目标、非目标、反目标

**目标**

- 通过 OpenAI SDK 以 HTTP 调用模型;用环境变量配置三个档次的模型,简单任务用便宜的模型。
- 用户用自然语言描述简历怎么写(先做什么后做什么);模型据此生成带序号和依赖关系的 plan。
- 用确定性算法按依赖图并发执行任务;每个任务以 ReAct 方式执行。
- 每个任务的结果存入一张以序号为键的结果表,供下游取用和事后排查。
- 每一步思考和工具调用实时通知前端,并写入日志。
- 工具白名单写在 skill 里,只读的步骤拿不到写工具。
- 篇幅要求(如"压到一页")是用户在 skill 里写的可编程配置,不是系统的硬性要求。有人需要一页,有人(如博士简历)不需要。

**非目标**(本阶段不做)

- 跨简历的记忆;对话存库;历史压缩。
- 网络搜索;Word 等其他输出格式。
- 把工具暴露为 MCP server(阶段 5);经历提炼、助手抽屉的迁移(阶段 4、6)。
- 模板分析:功能停用,不迁移(见 9.1)。
- 多 agent 协作;执行中向用户提问。

**反目标**(即使能跑也算失败)

- 由 LLM 决定任务的执行顺序或并发。
- 模型在规划或生成 skill 时给自己授予写数据库的权限。
- 简历里出现用户数据中没有的经历、数字、日期、技能。
- 框架代码里出现简历业务知识,导致它不能复用到提炼、抽屉上。
- 代码里写死"必须一页"之类的篇幅规则。

## 3. 约束

- 技术栈不变:Next.js App Router、TypeScript strict、Prisma + SQLite、zod。
- 这个 Next.js 版本有破坏性变更。实现任何路由(尤其是流式响应)之前,先读 `node_modules/next/dist/docs/` 里对应的指南。
- 新增依赖只有 `openai`,开发依赖只有 `vitest`(均已获同意)。YAML 解析、JSON Schema 校验等都不得引入新依赖。
- 新增 `npm run check` 脚本:类型检查 + lint + 测试。
- 应用是本地单用户、通过 npm 分发。不引入需要常驻的外部服务。
- 不保留新旧两套并存(用户指定):某条流程迁到新框架时,它的旧实现和与新版冲突的界面在同一步删除,不设切换开关。尚未迁移的流程(经历提取、助手抽屉)在各自的阶段之前继续用 Agent SDK。
- 质量把关的方式(用户指定):开发全程用单元测试,外部依赖全部 mock;全部做完后再跑消耗真实 token 的端到端测试,只跑核心路径(生成一份简历、继续修改一次)。不做新旧对比的评测集。"不编造"这条反目标由端到端测试里的事实核对把守,运行时只有 `review-resume` 报告,不拦截。

## 4. 考虑过的做法

**框架从哪来**

| 做法 | 取舍 | 结论 |
|---|---|---|
| 魔改 Shannon | Go + Rust + Python 三种语言,依赖 Temporal 常驻服务;代码搬不进 Next.js | 否 |
| Vercel AI SDK / Mastra | 省去多模型适配,但循环和调度是别人写好的,学不到 | 否 |
| 自己实现 | 工作量最大,但每一块都亲手做一遍 | **选定** |

**plan 从哪来**

| 做法 | 取舍 | 结论 |
|---|---|---|
| A. plan 写死在文件里 | 最稳定、最省钱;练不到规划,用户要懂依赖图才能改 | 否 |
| B. 模型根据两个 skill 生成 plan | 用户只写自然语言;多一次调用,plan 可能变化 | **选定** |
| C. 先 A 后 B | 可分步验证 | 被 B + 缓存取代 |

B 的波动用 plan 缓存抵消:skill 不变时复用上次校验通过的 plan。

## 5. 四个部分

### 5.1 大脑(LLM)

通过 `openai` 包调用任何 OpenAI 兼容的接口。

| 环境变量 | 含义 | 默认 |
|---|---|---|
| `LLM_BASE_URL` | 接口地址 | OpenAI 官方地址 |
| `LLM_API_KEY` | 密钥 | 无,必填 |
| `LLM_MODEL_FAST` | 快档模型名 | 无,必填 |
| `LLM_MODEL_STANDARD` | 中档模型名 | 无,必填 |
| `LLM_MODEL_STRONG` | 强档模型名 | 无,必填 |
| `AGENT_EVENT_QUEUE_CAPACITY` | 每个事件订阅者的队列容量 | `1000` |
| `AGENT_MAX_CONCURRENCY` | 同时执行的任务数上限 | `3` |
| `AGENT_FORCE_REPLAN` | `1` 时忽略 plan 缓存 | 关 |
| `AGENT_LOG_RESULT_MAP` | 执行结束后把结果表打到日志 | `NODE_ENV=development` 时开,否则关 |

前五项(地址、密钥、三个模型名)由用户在设置页面填写,存在本地的 `.env` 文件里,见 5.5。其余以 `AGENT_` 开头的是开发用开关,只通过环境变量设置,不出现在设置页面。

skill 只写档次(`fast` / `standard` / `strong`),不写模型名。三档共用一个地址和密钥 **[我的判断]**:够用且简单;要混用多家时再扩展。

HTTP 层的重试用 `openai` 包自带的(最多 2 次)。框架不做任务级重试。

费用:OpenAI 兼容接口只返回 token 数,不返回美元。界面改为显示 token 数和耗时,不再显示费用 **[我的判断]**。

### 5.2 手脚(Tools)

一个工具 = 名字 + 给模型看的说明 + 参数的 zod schema + 权限(`read` 或 `write`)+ 执行函数。执行函数拿到校验过的参数和运行上下文(runId、任务序号、本次运行的输入),返回可序列化为 JSON 的结果。

工具在进程内调用。接口形状有意贴近 MCP 的工具定义,阶段 5 再加一层把它们暴露出去。

阶段 2、3 的工具:

| 工具 | 权限 | 参数 | 返回 |
|---|---|---|---|
| `fetch_url` | read | `url` | 网页正文纯文本,截断到 20000 字符 |
| `list_experiences` | read | 无 | 每条经历的 id、标题、机构、类型、起止时间,及其各亮点的标题、标签、技术栈。不含 STAR 细节 |
| `get_experience` | read | `id` | 该经历的全部字段和全部亮点的全部字段 |
| `get_profile` | read | 无 | 个人信息、教育经历、技能清单 |
| `get_template` | read | 无(用本次运行的模板) | 清洗过的模板源码 |
| `compile_document` | read | `format`(目前只接受 `"typst"`)、`source` | `ok`、`errors[]`、`pageCount`、`fillRatio`、`charCount`、`sanitizedSource` |
| `submit_result` | read | 该任务 skill 的结果格式 | 见 6.4 |

说明:

- `fetch_url` 只接受 http/https,拒绝 localhost 和内网地址。失败时返回错误信息给模型,不抛异常。
- `compile_document` 复用现有的 `typstServerCompile.ts` 和 `sanitizeGeneratedTypst`。它先对源码做现有的自动修正,再编译;编译报错原样返回给模型。它不生成 PDF 文件,PDF 导出仍走现有的保存流程。
- `get_template` 复用现有的 `sanitizeTemplateSource`。
- 写数据库的工具本阶段不实现,但权限标记现在就要有。经历提取(阶段 4)按现状也不需要写工具,见 7.8。

工具结果放回模型上下文时,超过 20000 字符的截断并注明已截断。

### 5.3 记忆(Memory)

MVP 只有"当前窗口":

- 每个任务有自己独立的消息列表,任务结束即丢弃。
- 任务之间不共享对话,只通过结果表传递结果。
- 没有跨运行的记忆。plan 缓存不算记忆,它不含任何用户数据。

### 5.4 主见(Autonomy)

模型自己决定的:plan 的内容(拆成哪些任务、谁依赖谁)、给没有现成 skill 的任务写一个 skill、任务内用哪个工具、何时提交结果。

代码把守的:plan 的合法性、执行顺序和并发、每个任务能用哪些工具、步数上限、结果格式、生成的 skill 不得含写工具。

### 5.5 模型配置与设置页面

新增设置页面 `/settings`(用户指定),填写接口地址、密钥、快中强三档的模型名。

- 存放:`<数据目录>/.env`(用户指定存在本地 `.env` 文件)。安装版即 `~/.resume-agent/.env`;开发时是仓库根目录的 `.env`,该文件里已有的其他变量(如 `DATABASE_URL`)写入时必须原样保留。文件权限设为仅本人可读写。
- 生效:每次运行开始时从该文件读取配置,所以在设置页面保存后不需要重启。文件里没有的项,回退到进程环境变量 **[我的判断]**:方便开发时用环境变量临时覆盖。
- 密钥不回传给浏览器:读取接口只返回"是否已设置"和末四位;保存时密钥留空表示不修改 **[我的判断]**。
- 设置页面带一个"测试连接"按钮 **[我的判断]**:对三个模型各发一次极短的请求,逐个显示成功或报错。模型名填错是最常见的配置错误,这样不用跑一次完整生成才发现。
- 未配置完整时:导航栏的设置入口显示提醒;在生成页点生成会得到明确提示并附设置页面的链接。

接口:

| 方法与路径 | 作用 | 响应 |
|---|---|---|
| `GET /api/settings/llm` | 读取当前配置 | 地址、三个模型名、密钥是否已设置及末四位、缺少哪几项 |
| `PUT /api/settings/llm` | 保存(请求体 zod 校验) | 同上 |
| `POST /api/settings/llm/test` | 测试连接 | 三个档次各自的成功或错误信息 |

应用只在本机运行,这些接口和其他接口一样没有登录保护。

设置页面的样式在阶段 3 开始时写入前端设计文档。

### 5.6 对话数据的存放

沿用现有的 Prisma 字段,不改数据库结构:

| 对话 | 存在哪 | 何时写入 |
|---|---|---|
| 生成页的对话 | `GeneratedResume.chatHistory`(JSON 字符串,`{role, content}` 的数组) | 用户点保存简历时,和现在一样 |
| 经历提取的对话 | `Experience.chatHistory`(同样格式) | 用户点保存经历时,和现在一样 |

- 存的只是用户看得见的对话:用户的话,以及每轮结果里的说明文字。任务内部的思考、工具调用和工具结果不存进数据库,它们只在事件流里,开发时另写入日志文件(见第 8 节)。
- 还没保存时,对话只在页面状态里,刷新即丢失。这与现在的行为一致。
- 从历史记录打开一份已保存的简历继续修改:页面读出保存的对话和源码,随 `refine` 请求带上,和"生成后继续修改"是同一条路。
- 发给模型的"之前的对话"最多取最近 20 条 **[我的判断]**:MVP 不做历史压缩,用条数上限防止上下文过长。
- 读取时用 zod 校验 JSON 的形状;格式不对就当作空对话,不报错。
- 两张表里的 `sessionId` 字段新路径不读不写,保留到阶段 6 清理。

## 6. Skill

### 6.1 种类与存放

skill 有两个来源,按名字合并,用户目录优先 **[我的判断]**:

| 来源 | 位置 | 内容 |
|---|---|---|
| 内置 | 安装包根目录的 `skills/`(`package.json` 的 `files` 要加上它) | 随应用提供的 planning、plan、step |
| 用户 | `<数据目录>/skills/` | 用户改过的 plan 或 step;模型生成的放在其下的 `generated/` |

数据目录:安装版是 `~/.resume-agent`(`bin/resume-agent.js` 已在用,由它通过新环境变量 `RESUME_AGENT_DATA_DIR` 传入);开发时缺省为仓库根目录。这样做是因为安装包目录在升级时会被整个替换,也可能只读,用户的修改和生成的 skill 不能放在那里。

所有 skill 都不再放在 `.claude/` 下(用户指定)。knowledge 也在 `skills/` 里:把现有 `.claude/skills/` 下的写作指导复制过来作为内置 knowledge。

过渡期的后果 **[我的判断]**:阶段 6 之前,助手抽屉仍读写 `.claude/skills/` 里的旧副本,经历提取(阶段 4 之前)也仍读它。也就是说,这期间通过抽屉做的修改不影响新框架;要改新框架的行为,直接编辑 `skills/` 下的文件。复制时不是照搬:提取其中仍然有用的内容,与新流程冲突的部分(如把"必须一页"当硬性规则的表述)改写或去掉。只被已删除流程使用的旧 skill 随该流程一起删除。

每个 skill 是一个目录:`SKILL.md`(给模型看的正文)加 `skill.json`(配置,用 zod 校验)。用 JSON 而不是 YAML 头部,是为了不引入 YAML 解析依赖 **[我的判断]**。

| 种类 | 作用 | 谁写 |
|---|---|---|
| `planning` | 教模型怎么把自然语言流程拆成任务和依赖。全局一个 | 随应用提供 |
| `plan` | 用自然语言描述某个工作流先做什么后做什么。每个工作流一个 | 用户可改 |
| `step` | 执行某一步的说明书 | 随应用提供,或由模型生成 |
| `knowledge` | 可被 step 引用的写作知识(bullet 写法、读 JD、压一页等) | 随应用提供,用户可改 |

### 6.2 step skill 的配置

| 字段 | 含义 |
|---|---|
| `name` | 唯一名字 |
| `description` | 一两句话,解析任务时给模型看,用来匹配 |
| `tools` | 工具白名单 |
| `modelTier` | `fast` / `standard` / `strong` |
| `maxSteps` | ReAct 循环的步数上限 |
| `output` | 结果格式(JSON Schema) |
| `references` | 要拼进 system prompt 的 knowledge skill 名字列表 |
| `generated` | 是否由模型生成 |

system prompt = `SKILL.md` 正文 + 引用的 knowledge 正文 + 框架统一追加的一段(如何提交结果、先简述理由再调工具)。

### 6.3 plan skill 的配置

| 字段 | 含义 |
|---|---|
| `name` | 工作流名字,如 `resume-generation` |
| `outputSkill` | 哪个 step skill 的结果是整次运行的最终产出 |

`outputSkill` 的作用:应用要从最终结果里取 Typst 源码、公司、职位,所以必须知道哪个任务是终点,且它的格式固定。解析完成后,plan 里必须恰好有一个任务绑定到这个 skill,否则运行失败 **[我的判断]**。

### 6.4 结果格式与 `submit_result`

每个任务的工具列表里,框架自动加入 `submit_result`,它的参数就是该 skill 的 `output`。模型调用它并通过校验,任务即成功,参数就是任务结果。校验不通过时把错误返回给模型,它可以修正后重交(算一步)。

这样做是因为"用工具提交"在各家 OpenAI 兼容接口上都能用,比依赖接口的结构化输出参数更通用 **[我的判断]**。

由 JSON Schema 得到校验器的方式留给实现者:优先用已安装的 zod 4 自带的转换;若不可用,限定一个 schema 子集手写转换。不引入新依赖。

## 7. 工作流

```mermaid
flowchart TD
    A[开始: 运行输入] --> B{plan 缓存命中?}
    B -->|是| G
    B -->|否| C[规划: 模型读 planning skill 和 plan skill, 产出 plan]
    C --> D{代码校验 plan}
    D -->|不通过, 未超次数| C
    D -->|不通过, 超次数| X[运行失败]
    D -->|通过| E[任务 0: 解析 skill<br/>为每个任务匹配或生成 step skill]
    E --> F{代码校验绑定}
    F -->|不通过, 未超次数| E
    F -->|不通过, 超次数| X
    F -->|通过| S[写入缓存]
    S --> G[调度器按入度执行任务 1..n]
    G --> H[结束: 取 outputSkill 任务的结果]
```

### 7.1 规划

输入:planning skill 正文、plan skill 正文。不含本次运行的输入(JD 等),所以 plan 与具体 JD 无关。

输出(zod 校验),每个任务:

| 字段 | 含义 |
|---|---|
| `index` | 序号,从 1 开始连续 |
| `title` | 短标题,显示给用户 |
| `instruction` | 这一步要做什么,作为任务的指令 |
| `dependsOn` | 依赖的任务序号列表,可为空 |

规划阶段不指定 skill,也不指定结果格式。

代码校验:序号从 1 连续且不重复;`dependsOn` 只引用存在的序号且不含自身;无环;任务数在 1 到 12 之间。任何一条不满足,把具体错误反馈给模型重试,最多 2 次,仍不通过则运行失败并报出原因。

规划用强档模型 **[我的判断]**:它不常跑(有缓存),而一旦出错影响全局。

### 7.2 任务 0:解析 skill

固定在规划之后、所有用户定义的任务之前执行,序号为 0,结果同样进结果表。

输入:plan、所有 step skill 的名字和简介、所有工具的名字、说明和权限、所有 knowledge skill 的名字和简介。

对 plan 里的每个任务:

- 有合适的现成 step skill,就绑定它。
- 没有,就生成一个新的 step skill(正文和全部配置,含结果格式)。

输出:每个任务序号对应的 skill 名字,以及新生成的 skill 列表。

生成的 skill 落盘并在之后自动复用(用户确认)。对它的限制 **[我的判断]**,由代码强制:

- 只能使用权限为 `read` 的工具。含 `write` 工具即校验失败。
- `maxSteps` 不超过 8;`modelTier` 缺省为 `standard`。
- 名字不得与已有 skill 重复;不覆盖任何人工写的 skill。
- 写入 `<数据目录>/skills/generated/<name>/`,`generated` 为 true。用户之后可以查看、修改,或挪出该目录转为正式 skill。

代码校验:每个任务都有绑定;绑定的 skill 存在;生成的 skill 符合上述限制;恰好一个任务绑定到 `outputSkill`。不通过时反馈重试,最多 2 次。

### 7.3 plan 缓存

缓存内容:校验通过的 plan 和任务到 skill 的绑定。

缓存键:planning skill、该 plan skill、全部 step skill(含配置)、全部 knowledge skill 的名字和简介、全部工具的名字和权限,合起来的内容哈希。任何一项变了就失效。

存放:`<数据目录>/storage/agent/plan-cache/<plan 名>.json` **[我的判断]**。该目录不进 git。缓存键基于合并后的 skill 集合。

命中缓存时,规划和任务 0 都不执行;结果表的第 0 项标注"来自缓存"并带上绑定结果。`AGENT_FORCE_REPLAN=1` 时不读缓存。

### 7.4 调度器

确定性代码,不调用模型。

1. 算出每个任务的入度(它依赖的任务数)。
2. 入度为 0 的任务进入就绪队列。
3. 从队列取任务执行,同时在跑的不超过 `AGENT_MAX_CONCURRENCY`。
4. 队列为空且还有任务在跑时,等待。
5. 一个任务成功:结果入表;它的每个依赖者入度减 1,降到 0 的进入队列。
6. 一个任务失败:结果入表;所有直接或间接依赖它的任务标记为"被跳过"并入表。其余任务照常进行。
7. 所有任务都处于成功、失败或被跳过时,结束。

启动一个任务时,调度器从结果表取出它 `dependsOn` 里各任务的结果,连同本次运行的输入,作为参数传给任务。任务不能读表里的其他项。

运行的整体状态:`outputSkill` 对应的任务成功即为成功,否则为失败。

### 7.5 结果表

键是任务序号,值:

| 字段 | 含义 |
|---|---|
| `status` | `succeeded` / `failed` / `skipped` |
| `title`、`skill` | 任务标题和所用 skill |
| `output` | 通过校验的结果(仅成功时) |
| `error` | 失败原因,或"因任务 N 失败而跳过" |
| `durationMs`、`inputTokens`、`outputTokens`、`steps` | 用量 |

每项只写一次。结果先校验再入表。`AGENT_LOG_RESULT_MAP` 开启时,运行结束后把整张表完整打到日志。

### 7.6 任务执行(ReAct)

```mermaid
sequenceDiagram
    participant S as 调度器
    participant T as 任务执行器
    participant M as 模型
    participant W as 工具
    participant E as 事件流

    S->>T: skill、指令、运行输入、依赖结果
    T->>E: task_started
    loop 直到提交结果或达到 maxSteps
        T->>M: system prompt + 消息 + 白名单内的工具
        M-->>T: 文字(思考)和/或工具调用
        T->>E: thought
        alt 调用 submit_result 且通过校验
            T->>E: task_finished(succeeded)
            T-->>S: 结果
        else 调用其他工具
            T->>T: 检查白名单,校验参数
            T->>W: 执行
            W-->>T: 结果或错误
            T->>E: tool_call、tool_result
            T->>T: 把结果追加到消息
        else 只有文字,没有工具调用
            T->>T: 追加提醒: 请调用工具或提交结果
        end
    end
    T->>E: task_finished(failed, 超过步数)
    T-->>S: 失败
```

- 采用接口原生的工具调用,模型在调用工具前输出的文字就是"思考" **[我的判断]**:比让模型输出 `Thought:/Action:` 文本再解析更可靠,ReAct 的"想 → 做 → 看"结构不变。
- 一步 = 一次模型调用。模型一次返回多个工具调用时,按顺序逐个执行。
- 调用白名单外的工具、参数校验失败、工具执行出错:都把错误作为工具结果返回给模型,不终止任务。
- 首条用户消息 = plan 里的 `instruction` + 运行输入(JSON)+ 各依赖任务的结果(JSON,标明来自哪个序号和标题)。
- 步数用尽时的最后一次机会 **[我的判断]**:到达 `maxSteps` 仍未提交时,框架追加一条消息"步数已用尽,请立即提交你目前最好的结果",并只提供 `submit_result` 这一个工具,再调用一次模型。这次提交通过校验则任务成功,否则失败。这是通用机制,不含业务知识;它让 `generate-resume` 在没能完全收敛时仍交出最好的一版,而不是让用户空手而归。
- 任务失败的情况:最后一次机会仍未提交合格结果;模型接口报错且重试耗尽;单个任务超过 5 分钟。
- `submit_result` 只按 skill 的结果格式做校验,框架不提供按 skill 定制的校验钩子。业务上的要求(如篇幅)完全由 skill 正文表达,由模型在任务内自行判断是否达到。

### 7.7 用户关键路径

从用户视角看的四条路径。图里只画到"谁先做什么后做什么",任务内部的 ReAct 细节见 7.6。

**路径一:生成一份简历**

最常见的路径。plan 缓存命中时跳过规划和 skill 解析,直接进入执行。

```mermaid
sequenceDiagram
    actor U as 用户
    participant P as 生成页
    participant B as 后端
    participant M as 模型
    participant D as 数据库与编译

    U->>P: 粘贴 JD,选模板,点生成
    P->>B: 发起生成
    alt plan 缓存未命中
        B->>M: 按 planning skill 和用户的流程描述做规划
        M-->>B: plan(任务、序号、依赖)
        B->>B: 校验 plan
        B->>M: 任务 0: 为每个任务匹配或生成 skill
        M-->>B: 任务与 skill 的绑定
        B->>B: 校验绑定,写入缓存
    else 命中
        B->>B: 读取缓存的 plan 和绑定
    end
    B-->>P: plan 已就绪
    P-->>U: 显示任务列表
    par 读取并分析 JD
        B->>M: 任务 1、2
        M-->>B: JD 要点
    and 浏览经历库
        B->>M: 任务 3
        M->>D: 列出经历概要
        M-->>B: 经历概要
    end
    B-->>P: 各任务的思考、工具调用、完成状态
    B->>M: 任务 4: 选定亮点
    M->>D: 取选中经历的全部细节
    M-->>B: 选中的亮点
    B->>M: 任务 5: 生成简历
    loop 直到能编译且符合 skill 里的篇幅要求
        M->>D: 编译
        D-->>M: 报错、页数、填充率
    end
    M-->>B: 简历源码、公司、职位、说明
    B->>M: 任务 6: 检查
    M-->>B: 发现的问题
    B->>B: 关键词覆盖检查
    B-->>P: 最终结果
    P-->>U: 预览、说明、用量
```

**路径二:生成后继续修改**

不重跑 plan,只跑一个任务。对话由生成页随请求带上,后端不保存。

```mermaid
sequenceDiagram
    actor U as 用户
    participant P as 生成页
    participant B as 后端
    participant M as 模型
    participant D as 数据库与编译

    U->>P: 输入修改意见
    P->>B: 当前源码 + 这句话 + 本窗口内之前的对话
    B->>M: 单任务: 按 refine-resume skill 修改
    loop 直到能编译且符合 skill 里的篇幅要求
        M->>D: 按需取经历细节,编译
        D-->>M: 结果
        B-->>P: 思考、工具调用
    end
    M-->>B: 新的简历源码和说明
    B-->>P: 最终结果
    P-->>U: 更新预览,对话里追加这一轮
```

**路径三:用户修改流程**

用户改的是自然语言的流程描述。改动在下一次生成时生效:缓存失效,重新规划;遇到没有现成 skill 的新步骤,由模型生成一个并保存。

```mermaid
sequenceDiagram
    actor U as 用户
    participant F as skills 目录
    participant P as 生成页
    participant B as 后端
    participant M as 模型

    U->>F: 编辑流程描述(如加一步"调研公司背景")
    U->>P: 点生成
    P->>B: 发起生成
    B->>B: 流程描述变了,缓存失效
    B->>M: 重新规划
    M-->>B: 新 plan(多了一个任务)
    B->>M: 任务 0: 匹配或生成 skill
    M-->>B: 新步骤没有现成 skill,生成一个(只含只读工具)
    B->>B: 校验
    B->>F: 把生成的 skill 保存到 generated/
    B->>B: 写入新缓存
    B-->>P: plan 已就绪(标出哪个 skill 是新生成的)
    P-->>U: 显示新的任务列表
    Note over B,M: 之后与路径一的执行部分相同
    U->>F: 可选: 查看并修改生成的 skill
```

**路径四:某个任务失败**

失败不会让整次运行立刻中断:依赖它的任务被跳过,其余照常。最终是否算成功,只看产出简历的那个任务。

```mermaid
sequenceDiagram
    actor U as 用户
    participant P as 生成页
    participant B as 后端
    participant M as 模型

    U->>P: 点生成
    P->>B: 发起生成
    B->>M: 任务 1: 读取 JD(链接打不开)
    M-->>B: 步数用尽仍无结果
    B->>B: 任务 1 记为失败
    B->>B: 任务 2、4、5、6 依赖它,记为被跳过
    B->>M: 任务 3 不依赖它,照常执行
    M-->>B: 经历概要
    B-->>P: 运行失败: 产出简历的任务被跳过,原因是任务 1 失败
    P-->>U: 显示各任务状态和任务 1 的报错
    U->>P: 改为直接粘贴 JD 文本,重新生成
```

### 7.8 两种运行入口,以及对经历提取的支撑

框架对外提供两种入口:

| 入口 | 过程 | 用在哪 |
|---|---|---|
| 按 plan 运行 | 规划(或读缓存)→ 任务 0 → 调度执行 | 简历生成 |
| 单任务运行 | 直接用指定的 step skill 跑一次 ReAct,不经过规划、任务 0 和调度 | 生成后的修改;经历提取(阶段 4) |

单任务运行除了运行输入,还接受一段"之前的对话"(由前端带上),放在本次用户消息之前。结果同样写入只有一项的结果表,事件流和日志与按 plan 运行相同。

经历提取的详细设计属于阶段 4,这里只确认框架能承载它,不需要再改框架:

| 经历提取的特点 | 现在怎么做 | 在新框架里 |
|---|---|---|
| 多轮对话,模型会追问(如缺少量化数字时) | 靠 Agent SDK 的会话续接 | 每一轮是一次单任务运行。追问写在本轮结果的回复文字里,发生在两次运行之间,不是执行中途提问,所以与"执行中不询问用户"不冲突 |
| 每轮都返回完整的亮点列表和一段回复 | 模型调用 `submit_highlights` 工具 | step skill 的结果格式为"亮点列表 + 回复文字",用 `submit_result` 提交 |
| 用户在页面上手动改过亮点,或 @ 指定某一条 | 页面把当前亮点列表拼进消息 | 作为运行输入传入,不变 |
| 对话在刷新后还能继续 | 对话已随经历存在数据库里,另存了 SDK 的会话 id | 页面把已保存的对话随请求带上即可,不再需要会话 id |
| 保存到数据库 | 用户在页面上点保存,模型不直接写库 | 不变,所以不需要写工具 |
| 引用提取类的写作知识 | 靠 SDK 加载 skills | step skill 的 `references` |

## 8. 事件系统与钩子

思路参考《AI Agent 架构》第 6 章(Hooks 与事件系统),但不用 Redis,用进程内的队列(用户指定)。取它的三个要点:观察与控制分开;发布不阻塞主流程;事件分类,不重要的可以丢。

### 8.1 两条通道

| 通道 | 作用 | 能否影响执行 | 用在哪 |
|---|---|---|---|
| 事件总线 | 把发生了什么通知出去 | 不能。尽力而为,订阅者慢或出错都不影响任务 | 前端、控制台、日志文件 |
| 工具钩子 | 在工具调用前后插入检查 | 能。调用前的钩子可以拒绝这次调用 | 白名单检查、工具结果截断 |

不做暂停、恢复、人工审批这类控制事件:执行中不询问用户。

### 8.2 事件总线

```mermaid
flowchart LR
    T[任务执行器 / 调度器 / 规划] -->|publish, 不等待| B[事件总线<br/>按 runId 编 seq]
    B --> Q1[队列] --> S1[前端 SSE]
    B --> Q2[队列] --> S2[控制台]
    B --> Q3[队列] --> S3[日志文件]
```

- 发布方调用 `publish` 后立即返回,不等任何订阅者处理。
- 每个订阅者有自己的有界队列(容量 `AGENT_EVENT_QUEUE_CAPACITY`,默认 1000)和自己的消费循环,按入队顺序逐个处理。
- 队列满时:可丢弃的事件直接丢掉并计数;关键事件仍然入队。可丢弃的只有 `AGENT_THINKING`。
- 一个订阅者处理事件时抛错,只记一条警告,不影响其他订阅者,也不影响任务。
- 总线给每个事件加上 `seq`(每次运行内从 1 递增)和时间戳,前端据此排序。
- 运行结束前调用 `flush`,等所有队列清空,保证最后一个事件送达;最多等 5000 毫秒,超时记一条警告后照常结束运行。

事件(命名沿用该章的风格):

| 事件 | 何时 | 内容 |
|---|---|---|
| `RUN_STARTED` | 一次运行开始 | 工作流名或 skill 名 |
| `PLAN_READY` | plan 校验通过或读到缓存 | plan、是否来自缓存 |
| `SKILLS_RESOLVED` | 任务 0 完成 | 任务到 skill 的绑定、新生成的 skill 名 |
| `TASK_STARTED` | 调度器启动一个任务 | 标题、skill、模型档次 |
| `AGENT_THINKING` | 模型输出了文字 | 文字 |
| `TOOL_INVOKED` | 即将执行工具 | 工具名、参数 |
| `TOOL_OBSERVATION` | 工具返回 | 是否出错、结果 |
| `TASK_COMPLETED` | 任务结束(成功、失败或被跳过) | 状态、用量、错误;成功的任务带结果 `output` |
| `RUN_COMPLETED` | 运行结束 | 状态、总用量、最终结果 |

所有事件带 `runId`、`seq`、时间戳,任务内事件带 `taskIndex`。

订阅者:

- 前端:生成接口以 SSE 流式返回(见第 10 节)。`TOOL_OBSERVATION` 的结果截成前 500 字符的预览。属于阶段 3。
- 控制台:每个事件一行。
- 文件:`<数据目录>/storage/agent/runs/<runId>.jsonl`,每个事件一行完整 JSON(工具结果不截断)。该目录不进 git。只在 `AGENT_LOG_RESULT_MAP` 开启时启用 **[我的判断]**,因为里面有个人信息。

### 8.3 工具钩子

每次工具调用依次经过一串钩子:

- 调用前:每个钩子返回"放行"或"拒绝 + 原因"。任何一个拒绝,工具就不执行,原因作为工具结果返回给模型。
- 调用后:每个钩子可以改写结果。

内置两个钩子:

| 钩子 | 时机 | 行为 |
|---|---|---|
| 白名单 | 调用前 | 工具不在该任务 skill 的 `tools` 里(且不是 `submit_result`)就拒绝 |
| 截断 | 调用后 | 结果序列化后超过 20000 字符就截断并注明 |

钩子是同步链路的一部分,必须快;它们不发事件,事件由任务执行器统一发。

## 9. 简历生成工作流(阶段 3)

运行输入:`jdText`、`jdIsUrl`、`templateId`。

随应用提供的 plan skill(`resume-generation`,`outputSkill` 为 `generate-resume`)正文大意:读取 JD;分析 JD,提炼职位、公司和关键要求;浏览经历库;对照 JD 选出要用的经历和亮点;生成一页简历;最后检查。

随应用提供的 step skill:

| skill | 档次 | 工具 | 结果 | 引用的 knowledge |
|---|---|---|---|---|
| `read-jd` | fast | `fetch_url` | `jdText` | 无 |
| `analyze-jd` | fast | 无 | `company`、`role`、`keywords[]`、`requirements[]` | 读 JD |
| `survey-experiences` | fast | `list_experiences`、`get_profile` | 经历概要列表、个人信息 | 无 |
| `select-highlights` | standard | `get_experience` | 选中的亮点(经历 id、亮点 id、理由) | 读 JD |
| `generate-resume` | strong | `get_template`、`get_experience`、`get_profile`、`compile_document` | `typstSource`、`company`、`role`、`explanation` | 生成、bullet 写法、压一页 |
| `review-resume` | fast | `get_experience`、`get_profile` | `issues[]` | 读 JD |

预期模型规划出的图(实际以模型产出为准):

```mermaid
flowchart LR
    T1[1 读取 JD] --> T2[2 分析 JD]
    T3[3 浏览经历库]
    T2 --> T4[4 选定亮点]
    T3 --> T4
    T2 --> T5[5 生成简历]
    T4 --> T5
    T2 --> T6[6 检查]
    T5 --> T6
```

`generate-resume` 是最重的一步,`maxSteps` 为 12。它的 skill 正文要求模型:按模板填充内容 → 调 `compile_document` → 看是否报错、是否符合篇幅要求 → 修改 → 再编译,直到能编译且符合篇幅要求,然后提交。

篇幅要求不写在代码里。内置的默认做法是 `generate-resume` 引用 knowledge `resume-one-page-fitting`(一页,填充率达到 90%)。不需要一页的用户去掉这条引用或改写它即可;`compile_document` 只如实返回页数和填充率,怎么用由 skill 决定。提交的 `typstSource` 用最后一次编译返回的 `sanitizedSource`。现有 `resumeGen.ts` 里 system prompt 的各条规则(数据隔离、尊重模板、Typst 转义等)迁入这个 skill 的正文。

它取代 `autoConverge.ts` 的重试循环。旧的生成实现(`resumeGen.ts`、`autoConverge.ts`)在阶段 3 起不再被生成流程使用,仅因模板分析的代码依赖它们而保留(见 9.1)。

运行结束后仍由代码做的事(不属于任何任务):

- 编译最终的 `typstSource`,得到页数和填充率,随结果返回给前端,仅作为信息显示(如"2 页")。不据此判定成败,也不提示用户去缩短或填充。
- 关键词覆盖检查(`keywordCoverage.ts`),结果附在说明后面。JD 文本取自 `read-jd` 的结果,所以链接形式的 JD 现在也能检查。
- 上面两项和 `review-resume` 的 `issues` 都是按 skill 名字在结果表里找对应任务。用户改了流程导致某个任务不存在或失败时,跳过对应的后处理,并在说明里注明跳过了什么,不报错。

`review-resume` 的 `issues` 只附在说明后面给用户看,不触发自动修改 **[我的判断]**:图不能有环,自动返工属于以后的事。

### 9.1 模板分析停用

"分析模板"功能停用(用户指定):它测的是"这个模板多少字能填满一页",而一页不再是系统要求,生成任务也改为靠实际编译结果自行调整。

- 模板页去掉"分析模板"按钮和字数范围的显示。
- 代码不删,标记为 deprecated(用户指定,以后可能用上):`templateCalibration.ts`、`charRange.ts`、`/api/templates/[id]/analyze` 路由。数据库的 `ResumeTemplate.calibration` 字段保留。
- 新路径不读取也不更新模板的校准数据。
- 例外(用户指定):模板分析的代码依赖旧的生成实现(`resumeGen.ts`、`autoConverge.ts`),所以这两个文件连同 `charRange.ts` 也一并保留并标记 deprecated,不再被任何页面或路由使用。除此之外,不用的代码全部删除。

## 10. 接口

`POST /api/resume/generate`

请求体(zod):

| 字段 | 说明 |
|---|---|
| `jdText`、`jdIsUrl`、`templateId` | 发起一次新的生成 |
| `refine` | 可选。`{ currentTypstSource, message, history[] }`,见下 |

响应:SSE 流,逐条发送第 8 节的事件。`run_finished` 事件带最终结果:`typstSource`、`company`、`role`、`explanation`、总用量、结果表的摘要(每个任务的状态、标题、用量,不含 output)。

错误情况:请求体不合法(400,普通 JSON);模板不存在(404,普通 JSON);模型配置不完整(400,普通 JSON,列出缺哪几项,页面据此引导用户去设置页面);流开始之后的任何失败都通过 `run_finished` 的失败状态传达。

**后续修改(`refine`)**(用户确认):用户在生成后继续提修改意见时,不重跑整个 plan,而是跑一个只有单任务的运行,同样以 ReAct 执行,使用 step skill `refine-resume`(strong;工具同 `generate-resume`;结果格式同 `generate-resume`)。当前源码、用户的话、本窗口内之前的对话由前端随请求带上。服务端不保存任何对话状态,这符合"只有当前窗口"的记忆定义。单任务运行不经过规划和任务 0。

修改后要不要压回一页,由 `refine-resume` 的 skill 决定:它默认引用与 `generate-resume` 相同的篇幅 knowledge,用户改了那份 knowledge 或去掉引用,两处行为一起变。

前端(`/generate` 页面)的改造属于阶段 3 的范围:读取事件流,展示 plan、各任务状态、每步思考和工具调用。旧的显示逻辑(多轮结果、最佳一轮)删除。页面的具体样式在阶段 3 开始时写入前端设计文档。

相对现在的界面变化:

- 去掉"缩短到一页"和"填满空白"两个按钮(用户指定):篇幅是 skill 里的配置,不是系统要求。用户仍可在对话里自己提这类要求。
- 不再有"多轮中选最佳一轮"的展示:新流程只有一个最终结果,中间的尝试体现在事件流里。
- 用量显示 token 和耗时,不显示费用。

## 11. 类型

```mermaid
classDiagram
    class Tool {
      name
      description
      inputSchema
      access: read|write
      execute(args, ctx)
    }
    class StepSkill {
      name
      description
      tools[]
      modelTier
      maxSteps
      output
      references[]
      generated
      prompt
    }
    class PlanSkill {
      name
      outputSkill
      prompt
    }
    class Plan {
      tasks[]
    }
    class PlanTask {
      index
      title
      instruction
      dependsOn[]
    }
    class Resolution {
      bindings: index → skill 名
      generatedSkills[]
    }
    class TaskResult {
      status
      title
      skill
      output
      error
      durationMs
      inputTokens
      outputTokens
      steps
    }
    class Run {
      runId
      input
      plan
      resolution
      resultMap: index → TaskResult
    }
    Plan "1" --> "*" PlanTask
    Run --> Plan
    Run --> Resolution
    Run "1" --> "*" TaskResult
    Resolution --> StepSkill
    StepSkill --> Tool : 白名单
    PlanSkill --> StepSkill : outputSkill
```

## 12. 文件布局

```
vitest.config.mts         vitest 配置
src/lib/framework/        框架,不含简历知识;测试文件 <name>.test.ts 与被测文件同目录
  types.ts                跨文件共用的类型
  config.ts               从键值表解析模型配置和开关
  jsonSchema.ts           zod 与 JSON Schema 互转
  tool.ts                 Tool 类型、注册表
  skill.ts                skill 的类型、读取、合并、校验、system prompt 拼装
  events.ts               事件类型、EventBus(有界队列、订阅者隔离)
  subscribers.ts          控制台和 JSONL 文件两个事件订阅者
  hooks.ts                工具钩子链与两个内置钩子(白名单、截断)
  llm.ts                  LlmClient 接口与 OpenAI 实现,档次到模型名
  react.ts                单个任务的 ReAct 循环
  plan.ts                 plan 的 schema 与校验(含环检测)
  scheduler.ts            入度调度、结果表
  structuredCall.ts       强制工具提交、校验、把问题回馈给模型并重试的循环(规划与任务 0 共用)
  planner.ts              规划
  resolver.ts             任务 0:解析 skill
  planCache.ts            plan 缓存
  run.ts                  AgentRuntime 门面,把以上串起来
  index.ts                对外导出:显式列出的公开名字,其余(含 structuredCall.ts)为内部
src/lib/agent/tools/      简历相关的工具
skills/                   内置的 planning、plan、step、knowledge
<数据目录>/skills/         用户修改的和 generated/
<数据目录>/storage/agent/  plan-cache/、runs/
```

## 13. 依赖

- 依赖:`openai`(新增)、`zod`、Prisma、现有的 `typstServerCompile.ts`、`typstOutput.ts`、`templateSanitize.ts`、`keywordCoverage.ts`、`dotenv`(已有依赖,用于读写配置文件)。
- 被依赖:`/api/resume/generate`;之后的阶段 4、5、6。
- 不改数据库结构。

## 14. 留给实现者

- 各 skill 正文的具体措辞。
- JSON Schema 到校验器的转换方式(6.4)。
- 网页转纯文本的具体做法。
- 调度器的并发实现方式。
- SSE 在这个 Next.js 版本里的具体写法(先读其文档)。
- 单元测试:先写测试再写实现。每个单元 2 到 3 个基本用例即可,不求详尽;测试之间互相隔离,一个测试只验证一点;模型、文件系统、网络、时间等外部依赖全部 mock。至少覆盖 plan 校验(含环检测)、调度器(含失败跳过)、白名单钩子、生成 skill 的限制、步数用尽时的最后一次提交、事件总线的订阅者隔离。用 `vitest` 运行。
- 代码要易读、易改:依赖通过参数注入;按职责拆文件;在合适处使用设计模式(模型客户端用策略、工具和 skill 用注册表、钩子用责任链、事件用发布订阅、对外用门面)。

## Decisions

- 自己实现框架,不用 Shannon 或其他框架:Shannon 的技术栈搬不进来;目的是学习。
- 用 `openai` 包走 OpenAI 兼容接口:用户指定;一个接口覆盖多数模型。
- 模型按三档配置,skill 只写档次:换模型只改环境变量。
- 只抓取 JD 链接,不做网络搜索:用户指定,读到 JD 即可。
- 工具先进程内调用,MCP 放到阶段 5:避免协议细节拖慢核心。
- plan 由模型根据 planning skill 和自然语言的 plan skill 生成:用户指定;用户改流程不需要懂依赖图。
- 规划阶段不指定 skill 和结果格式,由固定的任务 0 负责匹配或生成 skill:用户指定;支持用户新定义的步骤。
- 结果格式由 step skill 声明:下游和应用拿到的结构稳定。
- plan 及绑定按内容哈希缓存:步骤一致、好排查、省调用。
- 调度是确定性的入度算法,队列空则等待:用户指定。
- 结果表以序号为键,含状态和用量,写一次,先校验再入表;失败则下游跳过、其余照跑:用户指定。
- 调度器按声明的依赖代取结果并作为参数传入:用户指定;避免读到未完成的任务。
- 执行中不询问用户:用户指定。
- 工具白名单写在 skill 里:用户指定;只读步骤不可能改数据库。
- 生成的 skill 落盘到数据目录的 `skills/generated/` 并自动复用:用户确认;可审查、可缓存。
- 生成的 skill 只能用只读工具:防止模型自我授权。
- plan skill 声明 `outputSkill`:应用需要一个格式固定的终点。
- 用 `submit_result` 工具提交结果:跨接口通用。
- 原生工具调用实现 ReAct:比解析文本可靠。
- "填满一页"的循环放在 `generate-resume` 任务内部:图不能有环。
- 步数用尽时强制提交一次最好的结果:避免没完全收敛就一无所获。
- 内置 skill 在安装包里,用户修改和生成的 skill 在数据目录,用户优先:安装包目录升级时会被替换。
- 所有 skill(含 knowledge)放在独立的 `skills/` 目录,不放 `.claude/`:用户指定。
- 篇幅要求是 skill 里的配置,代码不强制、界面不提示;去掉"缩短到一页"和"填满空白"按钮:用户指定,不同用户对篇幅的需求不同。
- 后续修改是单任务的 ReAct 运行,对话由前端带上:用户确认。
- 测试用 `vitest`,新增 `npm run check`:用户同意。
- 文档先只写中文,开发结束后补英文:用户指定。
- 模型配置通过设置页面填写,存在数据目录的 `.env` 文件:用户指定。
- 每次运行时读取配置文件:保存后无需重启。
- 密钥不回传浏览器;提供"测试连接":本地应用也不应把密钥明文送回页面;模型名填错最常见。
- 模板分析功能停用,代码(含它依赖的 `resumeGen.ts`、`autoConverge.ts`、`charRange.ts`)保留并标记 deprecated;其他不用的代码全删:用户指定。
- 对话沿用现有的 `chatHistory` 字段,只存用户可见的对话,保存时写入:不改数据库结构;内部过程属于日志而非对话。
- 发给模型的历史对话上限 20 条:MVP 不做压缩。
- 后处理按 skill 名字找任务,找不到就跳过并注明:用户可以自由改流程而不致报错。
- skill 的配置用 `skill.json`:不引入 YAML 依赖。
- 界面显示 token 和耗时,不显示费用:接口不返回费用。
- 不保留新旧并存,迁移即删除旧实现;不做对比评测,最后跑核心路径的端到端测试:用户指定。
- 事件用进程内的有界队列分发,发布不阻塞;控制类逻辑走单独的同步钩子:参考《AI Agent 架构》第 6 章的思路,用户指定不用 Redis。
- 单元测试每个单元 2 到 3 个基本用例,互相隔离,一个测试只验证一点,外部依赖全部 mock:用户指定。
- 用 `vitest.config.mts` 而不是 `.ts`:避免 ESM/CJS 配置加载警告;vitest 固定在 ^4.1.12,因为 5.x 需要 @types/node >= 22。
- eslint 忽略列表加入 `bin/**`:CLI 启动脚本里有既有的 lint 错误,不在本模块范围内。
- 重试循环抽成共用的 `structuredCall.ts`,不放在 planner 里:规划和任务 0 需要完全相同的循环。
- 生成的 skill 不能覆盖任何种类的人写 skill,且名字必须匹配 `/^[a-z0-9][a-z0-9_-]{0,63}$/`(只用小写,最长 64 个字符),与已有 skill 比较重名时不分大小写:名字会成为目录名,在不分大小写的文件系统上 `Research` 会写进 `generated/research/`。
- `RUN_STARTED` 在加载和检查 skill 之前发布:早期失败也被 `RUN_STARTED`/`RUN_COMPLETED` 包住。
- `PLAN_READY` 在规划完成后立即发布,早于 skill 解析:前端可以尽早显示流程。
- 成功的 `submit_result` 不发布工具事件,成功任务的 `TASK_COMPLETED` 在 `output` 里携带结果,失败和被跳过的任务不带:避免重复,事件流和 JSONL 日志仍是完整记录,界面在任务结束时就能显示结果;被拒的提交仍发布事件。
- 以失败告终的规划或解析尝试所花的 token 不计入运行用量:错误对象不携带用量。
- plan 校验(`plan.ts` 的 `validatePlan`)的环错误列出 Kahn 算法剩下的所有任务,包括环下游的任务:算法无法区分环上和环下游的任务;调度器本身不做环检测。
- 超时时不取消进行中的模型调用,其迟到的结果被丢弃,该任务不再发布事件或执行工具:接口不支持取消。
- 模型接口抛出的错误信息里,配置的密钥一律替换成 `***`,并丢弃原错误及其 `cause`;解析配置时去掉首尾空白,密钥含空白或控制字符视为缺失:SDK 的错误会原样引用请求头,密钥会进入结果、事件和日志。
- 规划和 skill 解析各自受与单任务相同的超时(300000 毫秒)限制,超时分别报"规划超时。"和"解析 skill 超时。":从不返回的模型调用否则会让 `runPlan` 永远挂起。
- 运行结束时的 `flush` 最多等 5000 毫秒,超时记一条警告并照常返回:一个永不结束的订阅者否则会让运行永远挂起。
- plan 缓存读取出错当作未命中,写入出错记一条警告后继续运行;plan 名称不能用作缓存文件名时仍明确报错:缓存只是加速,不应让运行失败,但名称错误若静默处理会导致每次都重新规划。
- step skill 的结果格式在加载时检查:必须是 `type: "object"` 且能转成校验器,否则报出 skill 名;任务 0 对生成的 skill 做同样的检查:结果格式会成为 `submit_result` 的函数参数,原先要到运行中途才发现;生成的 skill 若通不过这项检查,会让之后每次加载都失败。
- `index.ts` 用显式的导出列表,不再 `export *`:内部函数(`runTask`、`createPlan`、`resolveSkills` 等)不成为公开接口,以后可以自由修改。
- 保存生成的 skill 时先写 `SKILL.md` 再写 `skill.json`:加载器忽略没有 `skill.json` 的目录,两次写入之间失败也不会让之后的加载都出错。

## Open questions

无。
