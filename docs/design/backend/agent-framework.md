# Agent 框架与简历生成工作流

状态:阶段 2(框架核心)、阶段 3(简历生成迁移)、阶段 4(经历提炼迁移,见 7.8、7.9 和第 10 节)和阶段 6(助手抽屉迁移并移除 Agent SDK,见 7.10)已实现。覆盖 `PLAN.md` 的这四个阶段;实现中与原设计不一致之处已改进正文,并在 Decisions 里逐条记下。阶段 3 的实现计划是 `docs/superpowers/plans/2026-12-24-resume-generation-migration.md`,页面细节见 `docs/design/frontend.md`。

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
- 把工具暴露为 MCP server(阶段 5)。经历提炼已在阶段 4 迁移(7.9),助手抽屉已在阶段 6 迁移(7.10)。
- 模板分析:功能删除,不迁移(见 9.1)。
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
- 不保留新旧两套并存(用户指定):某条流程迁到新框架时,它的旧实现和与新版冲突的界面在同一步删除,不设切换开关。经历提取在阶段 4、助手抽屉在阶段 6 迁移,旧实现都在同一步删除;阶段 6 之后应用里没有任何东西再用 Agent SDK 或 Claude Code。
- 质量把关的方式(用户指定):开发全程用单元测试,外部依赖全部 mock;全部做完后再跑消耗真实 token 的端到端测试,只跑核心路径(生成一份简历、继续修改一次)。不做新旧对比的评测集。"不编造"这条反目标由端到端测试里的事实核对把守,运行时由生成步骤的数据隔离规则和固定的 bullet 句子把守;`review-resume` 只检查是否符合模板,不核对事实,也不拦截。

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

前五项(地址、密钥、三个模型名)由用户在设置页面填写,存在本地的 `.env` 文件里,见 5.5。其余以 `AGENT_` 开头的是开发用开关,不出现在设置页面。所有项都从同一个键值表读取:整个进程环境变量,再叠加数据目录 `.env` 文件里的值(文件里出现的键优先,即使值为空)。所以 `AGENT_` 开关也可以写在那个文件里;开发时那个文件就是仓库根目录的 `.env`,Next.js 本来就会把它载入进程环境,效果相同。

skill 只写档次(`fast` / `standard` / `strong`),不写模型名。三档共用一个地址和密钥 **[我的判断]**:够用且简单;要混用多家时再扩展。

HTTP 层的重试用 `openai` 包自带的(最多 2 次)。框架不做任务级重试。

费用:OpenAI 兼容接口只返回 token 数,不返回美元。界面改为显示 token 数和耗时,不再显示费用 **[我的判断]**。

### 5.2 手脚(Tools)

一个工具 = 名字 + 给模型看的说明 + 参数的 zod schema + 权限(`read` 或 `write`)+ 可选的标记(`tags`)+ 执行函数。执行函数拿到校验过的参数和运行上下文(runId、任务序号、本次运行的输入),返回可序列化为 JSON 的结果。

标记是框架之外的应用给工具贴的字符串,框架本身不认识任何具体标记,只按应用传入的隔离策略检查生成的 skill(见 5.4)。简历应用用两个标记:`network`(会联网)、`personal-data`(读用户的个人数据),定义在 `src/lib/agent/tools/policy.ts`。

工具在进程内调用。接口形状有意贴近 MCP 的工具定义,阶段 5 再加一层把它们暴露出去。全部工具注册在同一个 `ToolRegistry` 里(`src/lib/agent/tools/index.ts` 的 `buildResumeTools`),每次运行新建一个。

阶段 3 的工具(全部是 `read`):

| 工具 | 标记 | 参数 | 返回 |
|---|---|---|---|
| `fetch_url` | `network` | `url` | `{ url, text, truncated }`:`url` 是最后一跳的地址,`text` 是去掉 HTML 的正文,截到 20000 字符;出错时 `{ error }` |
| `list_experiences` | `personal-data` | 无 | `{ experiences }`:全部经历按创建时间从新到旧,每条 `id`、`title`、`org`、`type`、`startDate`、`endDate` 和 `highlights`;每个亮点 `id`、`title`、`summary`(即已保存的 `resumeBullet`,没有时为空字符串)、`tags`、`skills`。不含 STAR 细节 |
| `list_supplementary_highlights` | `personal-data` | `excludeHighlightIds`(必填,0 到 100 个非空 id:已用在简历上的亮点) | `{ experiences }`:与 `list_experiences` 相同的简要形状,只含不在排除列表里的亮点;一个亮点都不剩的经历不出现。不含 STAR 细节,也不含 `rawInput`、`chatHistory`、`sessionId`。只在页面填不满时由 `generate-resume`/`refine-resume` 调用 |
| `get_highlights` | `personal-data` | `ids`(1 到 20 个亮点 id)、`fields`(必填:亮点九个内容列 `title`、`situation`、`task`、`action`、`result`、`quantify`、`resumeBullet`、`tags`、`skills` 的非空、不重复子集) | `{ highlights, missing }`:按请求顺序、去重,每条只有 `id`、所属经历的抬头 `experience`(`id`、`title`、`org`、`type`、`startDate`、`endDate`、`location`)和 `fields` 点名的列;不存在的 id 列在 `missing`;一个都找不到时 `{ error }`。不含经历的 `rawInput`、`chatHistory`、`sessionId` |
| `get_profile` | `personal-data` | 无 | `{ profile }`:姓名、电话、邮箱、地区、GitHub、LinkedIn、教育经历列表、技能清单(`name`、`category`);没有保存时为空字符串和空列表 |
| `get_template` | `personal-data` | 无(用运行输入的 `templateId`) | `{ source }`:模板源码,其中的个人字段按已保存的个人信息改写;运行输入缺 `templateId` 或模板不存在时 `{ error }` |
| `compile_document` | `network` | `format`(只接受 `"typst"`)、`source` | `ok`、`errors[]`、`pageCount`、`fillRatio`(内容高度除以页高,可大于 1)、`charCount`;只有自动修正真的改动了提交的源码时才带 `sanitizedSource`(修正后的源码),没改动时不带这个字段;编译失败时 `ok` 为假、三个数字为 null,不抛异常 |
| `submit_result` | 无 | 该任务 skill 的结果格式 | 见 6.4(框架自动加入,不在注册表里) |

说明:

- `fetch_url` 只接受 http/https。每一跳(包括每次重定向)连接前都检查地址:主机名是 `localhost` 或以 `.localhost` 结尾(去掉末尾所有的点之后)的直接拒绝;IP 字面量(IPv6 先去掉方括号)和域名解析出的**每一个**地址都必须是公网地址,回环、私网、链路本地(含云元数据地址)、CGNAT、组播、保留段,以及 IPv6 的唯一本地、链路本地、站点本地、IPv4 映射/转换、NAT64、6to4、Teredo、文档段都拒绝。最多 5 次重定向;整次调用(所有跳、解析和读正文)共用一个 15 秒超时;正文最多读 2000000 字节;只接受 `text/html`、`application/xhtml+xml`、`text/plain`。去 HTML 的正则都是线性时间的(恶意页面不能让它卡住事件循环)。页面没有可读正文时返回"页面没有可读的正文(可能需要登录,或内容由脚本渲染)。请改为直接粘贴 JD 文本。"。所有失败都作为 `{ error }` 返回给模型,不抛异常。
- 已知限制:域名检查与实际连接之间有 DNS 重绑定窗口(fetch 连接时会再解析一次);不引入新依赖无法固定 IP。
- `compile_document` 标 `network`:Typst 编译器会按源码里的 `@preview` 包名联网下载。它先用 `sanitizeGeneratedTypst` 做现有的自动修正,再编译;编译报错原样返回给模型。编译函数由调用方注入(`src/lib/agent/typstCheck.ts` 的 `TypstEngine`),真实实现来自 `typstServerCompile.ts`。它不生成 PDF 文件,PDF 导出仍走现有的保存流程。
- `get_template` 复用现有的 `sanitizeTemplateSource`。
- 写数据库的工具本阶段不实现,但权限标记现在就有。上表的工具都不能写、改、删 skill 文件;经历提取(阶段 4)按现状也不需要写工具,见 7.8。
- 唯一的例外是助手抽屉(阶段 6,owner 裁定 D6):它的四个 skill 工具(`list_skills`、`read_skill`、`write_skill`、`delete_skill`,两个是 `write`)放在**另一个**注册表里(`src/lib/agent/tools/skillAdminTools.ts` 的 `buildAssistantTools`),只有助手的运行用它;`buildResumeTools` 不变,全部是 `read`。生成、修改、提取的运行拿不到这些工具,生成的 skill 也引用不了它们。详见 7.10。

工具结果放回模型上下文时,超过 20000 字符的截断并注明已截断。

### 5.3 记忆(Memory)

MVP 只有"当前窗口":

- 每个任务有自己独立的消息列表,任务结束即丢弃。
- 任务之间不共享对话,只通过结果表传递结果。
- 没有跨运行的记忆。plan 缓存不算记忆,它不含任何用户数据。

### 5.4 主见(Autonomy)

模型自己决定的:plan 的内容(拆成哪些任务、谁依赖谁)、给没有现成 skill 的任务写一个 skill、任务内用哪个工具、何时提交结果。

代码把守的:plan 的合法性、执行顺序和并发、每个任务能用哪些工具、步数上限、结果格式、skill 文件固定的工具参数(6.2 的 `toolArgs`,模型看不到也改不了)、生成的 skill 的工具限制。

生成的 skill 的工具限制(人写的 skill 不受限):

| 限制 | 在哪检查 |
|---|---|
| 只能使用 `read` 工具 | 任务 0 校验;每次加载 skill 时复查 |
| 不能同时含 `network` 类和 `personal-data` 类工具 | 同上 |
| 含 `network` 类工具的生成 skill 所绑定的任务,不能直接或间接依赖使用了 `personal-data` 类工具的任务(不论那个任务的 skill 是人写的还是生成的) | 任务 0 校验;读到 plan 缓存时复查 |
| 不能带 `toolArgs` | 任务 0 的提交格式里没有这个字段;每次加载时复查 |

后两类工具的配对是应用传给框架的策略(`GeneratedSkillPolicy`,简历应用的是 `RESUME_SKILL_POLICY`:`{ isolate: [{ sink: "network", source: "personal-data" }] }`),框架代码里没有具体标记名。目的:模型生成的 skill 不能把用户的个人数据发到网上。

每次加载 skill 时,对 `generated/` 下的每个 skill 都重新做一遍前两条和第四条检查:那里的文件可能在生成之后被人改过。不通过时这次运行在调用模型之前就失败,并列出问题。

### 5.5 模型配置与设置页面

新增设置页面 `/settings`(用户指定),填写接口地址、密钥、快中强三档的模型名。

- 存放:`<数据目录>/.env`(用户指定存在本地 `.env` 文件)。数据目录是环境变量 `RESUME_AGENT_DATA_DIR`(由 `bin/resume-agent.js` 设置),没设置时是当前工作目录。安装版即 `~/.resume-agent/.env`;开发时是仓库根目录的 `.env`,该文件里已有的其他变量(如 `DATABASE_URL`)和注释写入时原样保留。
- 写入格式:只改这五个键所在的行,文件里没有的键追加在末尾;值写成单引号形式 `KEY='value'`(dotenv 里单引号内是字面量,不需要转义),空值写成 `KEY=`;同一个键的后续重复行被删掉。值里有单引号、换行或其他控制字符时保存被拒绝(会破坏文件或注入新行);密钥里不能有空白。
- 写入方式:先在同目录用排他方式(`wx`)新建一个名字唯一、权限 0600 的临时文件,写完再改名覆盖目标文件,最后把目标文件权限再设一次 0600。这样密钥只会落进一个新建的、仅本人可读写的文件。
- 生效:每次运行开始时从该文件读取配置,所以在设置页面保存后不需要重启。读取结果是整个进程环境变量再叠加文件里的值:文件里出现的键优先,即使值为空;文件里没有的键回退到进程环境变量 **[我的判断]**:方便开发时用环境变量临时覆盖。
- 密钥不回传给浏览器:读取接口只返回"是否已设置"和末四位(密钥短于 12 个字符时不给末四位);保存时密钥留空表示不修改 **[我的判断]**。已保存过密钥时,改了接口地址就必须重新填密钥,否则保存被拒绝:防止已保存的密钥被指向别的服务器。
- 设置页面带一个"测试连接"按钮 **[我的判断]**:对三个模型各发一次极短的请求(每档 20 秒超时),逐个显示成功或报错,错误信息里的密钥替换成 `***`。它只测**已保存**的配置:密钥不在浏览器里,无法测表单里还没保存的值。模型名填错是最常见的配置错误,这样不用跑一次完整生成才发现。
- 未配置完整时:导航栏的设置入口显示提醒;在生成页点生成会得到明确提示并附设置页面的链接。

接口(全部只接受本机请求,见下):

| 方法与路径 | 请求体 | 成功响应 | 错误 |
|---|---|---|---|
| `GET /api/settings/llm` | 无 | `{ baseUrl, modelFast, modelStandard, modelStrong, apiKeySet, apiKeyLast4, missing }` | 403;读取出错 500 |
| `PUT /api/settings/llm` | `{ baseUrl, apiKey, modelFast, modelStandard, modelStrong }`(zod 校验;`apiKey` 为空表示不修改;`baseUrl` 为空或 http/https 地址) | 同 GET | 403;415(不是 JSON);400 `{ error: "请求内容不合法。", issues }`(含改了地址却没带新密钥,`issues: ["apiKey"]`);写入出错 500(密钥替换成 `***`) |
| `POST /api/settings/llm/test` | 严格的空对象 `{}` | `{ fast, standard, strong }`,每档 `{ ok: true }` 或 `{ ok: false, error }` | 403;415;400 `{ error: "请求内容不合法。", issues }`;配置不完整 400 `{ error: "模型配置不完整,请先保存。", missing }` |

- 本机请求:`Host` 必须是 `localhost`、`127.0.0.1` 或 `[::1]`(端口不限),带 `Origin` 时它的主机必须与 `Host` 相同,否则 403 `{ error: "只允许从本机访问。" }`(`src/lib/localOnly.ts`)。原因:`next dev` 默认监听所有网卡,局域网里的机器或 DNS 重绑定的网页可以改接口地址把密钥发走。生成接口用同一个检查(第 10 节)。
- 400 的 `issues` 只列字段名,从不回显提交的值(里面可能有密钥)。

设置页面的样式见 `docs/design/frontend.md` 第 4 节。

### 5.6 对话数据的存放

沿用现有的 Prisma 字段,对话不需要新的表或列:

| 对话 | 存在哪 | 何时写入 |
|---|---|---|
| 生成页的对话 | `GeneratedResume.chatHistory`(JSON 字符串,`{role, content}` 的数组) | 用户点保存简历时,和现在一样 |
| 经历提取的对话 | `Experience.chatHistory`(同样格式) | 用户点保存经历时,和现在一样 |

- 存的只是用户看得见的对话:用户的话,以及每轮结果里的说明文字。任务内部的思考、工具调用和工具结果不存进数据库,它们只在事件流里,开发时另写入日志文件(见第 8 节)。
- 还没保存时,对话只在页面状态里,刷新即丢失。这与现在的行为一致。
- 从历史记录打开一份已保存的简历继续修改:**本阶段未实现**(owner 确认)。设想是页面读出保存的对话和源码,随 `refine` 请求带上,和"生成后继续修改"是同一条路;历史页目前没有这个入口。
- 发给模型的"之前的对话"最多取最近 20 条(框架的 `HISTORY_LIMIT`)**[我的判断]**:MVP 不做历史压缩,用条数上限防止上下文过长。生成接口另外拒绝超过 200 条的 `history`(400)。
- 读取时用 zod 校验 JSON 的形状;格式不对就当作空对话,不报错。
- 两张表里原有的 `sessionId` 列(旧 CLI 会话编号)已删除(迁移 `20261225090000_drop_session_ids`,见 Decisions)。

## 6. Skill

### 6.1 种类与存放

skill 有两个来源,按名字合并,用户目录优先 **[我的判断]**:

| 来源 | 位置 | 内容 |
|---|---|---|
| 内置 | 安装包根目录的 `skills/`(`package.json` 的 `files` 要加上它) | 随应用提供的 planning、plan、step |
| 用户 | `<数据目录>/skills/` | 用户改过的 plan 或 step;模型生成的放在其下的 `generated/` |

数据目录:安装版是 `~/.resume-agent`(`bin/resume-agent.js` 已在用,由它通过新环境变量 `RESUME_AGENT_DATA_DIR` 传入);开发时缺省为仓库根目录。这样做是因为安装包目录在升级时会被整个替换,也可能只读,用户的修改和生成的 skill 不能放在那里。

所有 skill 都不再放在 `.claude/` 下(用户指定)。knowledge 也在 `skills/` 里:当初把 `.claude/skills/` 下的写作指导提取过来作为内置 knowledge;阶段 6 删除了 `.claude/skills/` 整个目录(没有代码再加载它),npm 包的 `files` 也不再包含 `.claude/`。

复制时不是照搬:提取其中仍然有用的内容,与新流程冲突的部分(如把"必须一页"当硬性规则的表述)改写或去掉。

阶段 3 实际的内置 knowledge:`resume-jd-reading`(读 JD、内容取舍、按标签选亮点、工作经历优先于项目)、`resume-bullet-writing`(bullet 写法)、`resume-typst-writing`(数据隔离、尊重模板、时间倒序、技能区、加粗、Typst 转义;原 `resumeGen.ts`(已删除)system prompt 的规则在这里)、`resume-one-page-fitting`(一页且填充率不低于 0.9 的压缩与填充做法)。

阶段 4 新增的内置 knowledge:`star-q-extraction`(把原文拆成 STAR-Q 亮点、标签、按行业标准名称记录技能)和 `resume-highlight-extraction`(五个视角、绝不编造数字、核实纪律、待确认清单与优先顺序),分别取自 `.claude/skills/` 的同名旧 skill。规则照搬,只改了交叉引用和与新流程不符的工具与输出格式说明:提交方式从 `submit_highlights` 工具改为任务的结果;待确认的事项写进回复,不在亮点内容里加 `[TO CONFIRM]` 标记(亮点内容会原样保存);"逐条起草、确认后再下一条"改为每轮提交完整列表、在回复里追问、下一轮再改。

阶段 6 起,助手抽屉直接查看和修改 `skills/`(或安装版的用户 skill 目录)里的这些 skill,见 7.10。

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
| `generated` | 是否由模型生成(`generated/` 下的 skill 不论文件里怎么写都算生成的) |
| `toolArgs` | 可选。固定工具的顶层参数:`{ 工具名: { 参数名: 值 } }`,见下 |

system prompt = `SKILL.md` 正文 + 引用的 knowledge 正文 + 框架统一追加的一段(如何提交结果、先简述理由再调工具)。

`SKILL.md` 正文会原样成为 system prompt,所以正文只写固定的祈使句:不写"可选""你可以决定"之类关于"怎么做"的余地,也不写给用户看的"如何修改"说明。给用户的定制说明(怎样覆盖内置 skill、怎样把 bullet 改成从 STAR-Q 重写、怎样关掉一页要求、怎样改流程)只放在 `skills/README.md`:加载器只把含 `skill.json` 的子目录当作 skill,根目录的普通文件被忽略,模型看不到它。

**`toolArgs`(固定的工具参数)**

| 方面 | 行为 |
|---|---|
| 模型看到的工具 | 固定的参数从该工具的参数说明里去掉(`properties` 和 `required` 都去掉),模型不知道它们存在 |
| 调用时 | 固定值覆盖模型给的同名参数;模型的参数不是对象时整体换成固定值。`submit_result` 和参数无法解析的调用不合并 |
| 合并的时机 | 在钩子、参数校验和执行之前(8.3),所以 `TOOL_INVOKED` 事件、钩子、校验和工具拿到的都是合并后的参数;对话历史里保留模型原本的调用 |
| 加载时检查 | 工具必须在该 skill 的 `tools` 里;参数名必须是该工具参数里的顶层属性;值必须通过该工具自己的 zod schema。任何一条不满足,这次运行在调用模型之前失败,报出 skill 名 |
| 生成的 skill | 不能带:任务 0 的提交格式里没有这个字段(模型给了也会被丢掉),`generated/` 下的文件带了就在加载时报错 |
| plan 缓存 | 缓存键包含整个 step skill,改 `toolArgs` 会让缓存失效 |

作用:bullet 怎么产生由 skill 文件决定,不由模型在运行时选择。例如 `generate-resume` 固定 `get_highlights` 的 `fields` 为 `["title", "resumeBullet", "tags", "skills"]`,模型拿不到 STAR 细节,只能沿用已保存的 bullet(第 9 节)。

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
- 不能同时含 `network` 类和 `personal-data` 类工具;含 `network` 类工具时,它绑定的任务不能直接或间接依赖使用了 `personal-data` 类工具的任务(5.4;具体标记由应用的策略给出)。
- 不能带 `toolArgs`(6.2)。
- `maxSteps` 不超过 8;`modelTier` 缺省为 `standard`。
- 名字不得与已有 skill 重复;不覆盖任何人工写的 skill。
- 写入 `<数据目录>/skills/generated/<name>/`,`generated` 为 true。用户之后可以查看、修改,或挪出该目录转为正式 skill。

解析 skill 的 system prompt 把隔离策略逐条告诉模型;给模型看的工具列表带上每个工具的权限和标记。

代码校验:每个任务都有绑定;绑定的 skill 存在;生成的 skill 符合上述限制;恰好一个任务绑定到 `outputSkill`。不通过时反馈重试,最多 2 次。依赖规则也适用于之前的运行生成、这次被绑定的 skill。

之后每次加载 skill(不论是否命中缓存),`generated/` 下的每个 skill 都重新按前三条检查一遍,见 5.4。

已知限制:模型不能用已存在的生成 skill 的名字重新生成一个 skill(重名即校验失败);要换掉一个生成的 skill,用户需先手动删除或改名它的目录。

### 7.3 plan 缓存

缓存内容:校验通过的 plan 和任务到 skill 的绑定。

缓存键:planning skill、该 plan skill、全部 step skill(含配置,包括 `toolArgs`)、全部 knowledge skill 的名字和简介、全部工具的名字、权限和标记,合起来的内容哈希。任何一项变了就失效:给工具改了标记,按旧标记校验过的绑定就不再复用。

缓存键不含应用的隔离策略,所以命中缓存时,框架用当前策略对缓存的 plan 和绑定重新检查一遍依赖规则(5.4);不通过就记一条警告,当作未命中重新规划。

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
    B->>M: 任务 1: 分析 JD
    opt JD 是链接
        M->>D: 抓取网页(只调一次 fetch_url)
    end
    M-->>B: JD 要点
    B-->>P: 各任务的思考、工具调用、完成状态
    B->>M: 任务 2: 选定亮点
    M->>D: 列出经历和亮点简介(只调一次)
    M-->>B: 选中的亮点 id 和理由
    B->>M: 任务 3: 生成简历
    M->>D: 取模板、个人信息,按 id 取选中的亮点(只取 skill 固定的列)
    loop 直到能编译且符合 skill 里的篇幅要求
        M->>D: 编译
        D-->>M: 报错、页数、填充率
        opt 页面填不满
            M->>D: 取补充亮点(排除已用的 id),再按 id 取回
        end
    end
    M-->>B: 简历源码、公司、职位、说明
    B->>M: 任务 4: 检查
    M->>D: 取模板,对照是否符合模板
    M-->>B: 发现的问题
    B->>B: 终稿编译、附上检查结果
    B-->>P: 最终结果(RUN_FINISHED)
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
    B->>M: 任务 1: 分析 JD(链接打不开)
    M-->>B: 说明原因,提交通不过结果格式的结果,步数用尽
    B->>B: 任务 1 记为失败
    B->>B: 任务 2 到 4 都直接或间接依赖它,记为被跳过
    B-->>P: 运行失败: "无法读取该链接的内容,请改为直接粘贴 JD 文本。"
    P-->>U: 显示各任务状态和这句固定的提示
    U->>P: 改为直接粘贴 JD 文本,重新生成
```

### 7.8 两种运行入口,以及对经历提取的支撑

框架对外提供两种入口:

| 入口 | 过程 | 用在哪 |
|---|---|---|
| 按 plan 运行 | 规划(或读缓存)→ 任务 0 → 调度执行 | 简历生成 |
| 单任务运行 | 直接用指定的 step skill 跑一次 ReAct,不经过规划、任务 0 和调度 | 生成后的修改(`refine-resume`);经历提取(`extract-highlights`,阶段 4);助手抽屉(`assistant`,阶段 6) |

单任务运行除了运行输入,还接受一段"之前的对话"(由前端带上),放在本次用户消息之前。结果同样写入只有一项的结果表,事件流和日志与按 plan 运行相同。

经历提取在阶段 4 按下表迁移到框架上(详细设计见 7.9,接口见第 10 节),框架本身没有改动:

| 经历提取的特点 | 阶段 4 之前(Agent SDK) | 在新框架里(已实现) |
|---|---|---|
| 多轮对话,模型会追问(如缺少量化数字时) | 靠 Agent SDK 的会话续接 | 每一轮是一次单任务运行。追问写在本轮结果的回复文字里,发生在两次运行之间,不是执行中途提问,所以与"执行中不询问用户"不冲突 |
| 每轮都返回完整的亮点列表和一段回复 | 模型调用 `submit_highlights` 工具 | step skill 的结果格式为"亮点列表 + 回复文字",用 `submit_result` 提交 |
| 用户在页面上手动改过亮点,或 @ 指定某一条 | 页面把当前亮点列表拼进消息 | 作为运行输入 `currentHighlights`、`mentionedIndexes` 传入 |
| 对话在刷新后还能继续 | 对话已随经历存在数据库里,另存了 SDK 的会话 id | 页面把已保存的对话随请求带上即可,不再需要会话 id |
| 保存到数据库 | 用户在页面上点保存,模型不直接写库 | 不变,所以不需要写工具 |
| 引用提取类的写作知识 | 靠 SDK 加载 skills | step skill 的 `references` |

### 7.9 经历提取工作流(阶段 4)

`/experience` 页面点"提取 Highlights"或在对话里发消息,都是一次单任务运行:`POST /api/experience/distill` 用固定的内置 step skill `extract-highlights` 调用 `runtime.runSingleTask`,模型是 `/settings` 里配置的强档模型,过程通过 SSE 实时显示在与生成页相同的进度面板里。应用只用这个写在代码里的名字走单任务入口,名字从不取自请求或模型(与 `refine-resume` 相同)。

| skill | 档次 | 步数上限 | 工具 | 结果 | 引用的 knowledge |
|---|---|---|---|---|---|
| `extract-highlights` | strong | 3 | 无 | `reply`(给用户的中文回复)、`highlights[]`(每条 `title`、`situation`、`task`、`action`、`result`、`quantify`、`resumeBullet` 为字符串,`tags`、`skills` 为字符串数组,九项都必填) | `resume-highlight-extraction`、`star-q-extraction`、`resume-bullet-writing` |

- 档次取 strong:提取的质量决定了经历库里所有亮点和 bullet 的质量,阶段 4 之前用的也是 Claude Code 的默认(强)模型;每轮只有一次模型调用,代价可接受。
- 步数上限 3:没有工具,第一次提交合格时一步就结束;不合格的提交会被框架退回并说明原因,3 步留出两次重试,之后还有框架的最后一次强制提交。结果格式只有字符串和字符串数组,让第一次就合格成为常态。
- 运行输入是 `{ experience: { type, title, org, rawInput }, message, currentHighlights, mentionedIndexes }`。`message` 为空表示全新提取;不为空表示按用户这一轮的要求修改,此时以 `currentHighlights`(带 `index`,反映页面上的手动修改)为准,点名的亮点只改那几条,其余原样带回。每一轮都带上原文,清空过对话也不会丢掉材料。
- 多轮对话:页面把保存的对话(最近 20 条)作为 `history` 随请求发来,服务端用 zod 校验条数和长度;服务端不保存任何对话状态,也不再需要 SDK 的会话 id。
- 运行结果先用 zod 校验成 `{ reply, highlights }` 才交给页面;不合格时这一轮算失败,页面上的亮点不变。
- 保存仍由用户在页面上点"保存",走原来的 `/api/experiences` 接口,亮点的数据形状不变;模型不写库,所以不需要写工具。

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as /experience 页面
    participant A as POST /api/experience/distill
    participant R as AgentRuntime
    participant M as 强档模型
    U->>P: 点"提取 Highlights",或在对话里发消息(可 @ 亮点)
    P->>A: experience、message、当前亮点、点名序号、最近 20 条对话
    A->>A: 本机检查、JSON、zod 校验、模型配置
    A-->>P: SSE 开始
    A->>R: runSingleTask("extract-highlights", 输入, 对话)
    R-->>P: RUN_STARTED、TASK_STARTED(含模型档次)
    R->>M: system prompt(skill 正文 + 三份 knowledge)+ 对话 + 运行输入
    M-->>R: submit_result { reply, highlights }
    R-->>P: TASK_COMPLETED
    A->>A: zod 校验结果
    A-->>P: RUN_FINISHED { status, reply, highlights, usage, tasks }
    P->>P: 亮点填进左侧列表,回复追加到对话
    U->>P: 点"保存"(原有接口,不变)
```

### 7.10 助手抽屉(阶段 6)

右下角的助手抽屉用来**通过对话查看和修改应用自己的 skill**。阶段 6 之前它调用本机的 Claude Code CLI(Agent SDK),读写 `.claude/` 下的文件;现在每一轮是一次单任务运行:`POST /api/assistant` 用固定的内置 step skill `assistant` 调用 `runtime.runSingleTask`,模型是 `/settings` 里配置的强档模型,过程通过 SSE 显示在与生成页相同的进度面板里(工具调用可见)。

owner 裁定 D6(原话):"skill 只能由你自己在背后修改,不能让模型改指令,也不能有任何工具去写 skill 文件.这个只适用于除了抽屉助手之外的其他路径。抽屉助手随便改。"所以抽屉是**唯一**可以写、删 skill 文件的路径;生成、修改、经历提取和生成的 skill 仍然没有任何写 skill 的工具。

| skill | 档次 | 步数上限 | 工具 | 结果 | 引用的 knowledge |
|---|---|---|---|---|---|
| `assistant` | strong | 10 | `list_skills`、`read_skill`、`write_skill`、`delete_skill` | `reply`(非空字符串,按用户消息的语言写,默认中文) | 无 |

运行输入是 `{ message, mentionedSkills }`:`mentionedSkills` 是用户在消息里 @ 的 skill 名;不为空时,skill 只读写和删除这几个(消息里另外点名的除外)。之前的对话由抽屉随请求带上(最近 20 条),服务端不保存任何会话。

**skill 工具**(`src/lib/agent/tools/skillAdminTools.ts`,结果和错误都是给模型看的英文;出错一律返回 `{ error }`,不抛异常):

| 工具 | 权限 | 参数 | 返回 |
|---|---|---|---|
| `list_skills` | read | 无 | `{ builtInFolder, userFolder, userFolderIsBuiltIn, skills }`;每个 skill `name`、`kind`、`description`、`origin`(`built-in` / `user` / `generated`)、`status`(`active`;`replaced`:被另一个同名副本取代;`broken`:加载不了)、`problems`(会让运行拒绝启动的问题) |
| `read_skill` | read | `name` | 运行实际使用的那份:`name`、`origin`、`status`、`folder`、`skillJson`(解析后的对象;不是合法 JSON 时改为 `skillJsonText` 原文)、`skillMd`、`loadError?` |
| `write_skill` | write | `name`、`skillMd?`(最多 14000 字符)、`skillJson?`(序列化后最多 4000 字符),至少给一个 | 先按加载规则检查,通过后写入用户 skill 目录:`{ ok, skill, written: [文件路径], replacesBuiltIn, note }`;不通过时 `{ error, problems }`,什么都不写 |
| `delete_skill` | write | `name` | 删除用户 skill 目录里该 skill 的整个目录:`{ ok, deleted, note? }`;仍被别的 skill 需要时 `{ error, dependents, problems }` |

`write_skill` 的检查(与运行启动时框架的检查一致,用英文报告):

- 名字符合框架的 skill 名规则(`/^[a-z0-9][a-z0-9_-]{0,63}$/`,与生成 skill 的规则相同),不能是 `generated`;`skill.json` 里的 `name` 必须等于这个名字(即目录名)。
- 只给了一个文件时,另一个取用户目录里的现有文件;用户目录里没有、但有同名内置 skill 时,取内置的那份(复制到用户目录);两处都没有就是新 skill,必须两个文件都给。
- 用框架自己的 `SkillStore` 加载拼好的文件(种类的 schema、JSON 格式);再查 step skill 的 `output` 必须是 `type: "object"` 的合法 JSON Schema、`tools` 必须在简历注册表里(`assistant` 自己对照 skill 工具)、`toolArgs` 要对得上真实工具的参数 schema、`references` 必须是存在的 knowledge、plan 的 `outputSkill` 必须是 step skill、有 plan 就要有 planning skill。
- 只拒绝**这次写入新引入**的问题:别的 skill 原本就有的问题不挡写入(抽屉正是用来修它们的),但写入弄坏别的 skill(例如把被引用的 knowledge 改成 step)会被拒绝并点名。
- 用户目录与内置目录不同时,写入的 skill 的种类必须与同名内置 skill 相同:框架按种类分别合并,种类不同就不会取代内置的那份。
- 文件只会是 `SKILL.md` 和 `skill.json`,先写 `SKILL.md` 再写 `skill.json`(与框架保存生成 skill 的顺序相同:没有 `skill.json` 的目录不算 skill);写入走现有的磁盘适配器(`createSkillFs`)。

`delete_skill` 拒绝的情况:名字不合法;用户目录里没有这个 skill(只有内置的那份时说明内置 skill 不能删);删掉后会让别的 skill 出问题(被 `references` 引用的 knowledge、plan 的 `outputSkill`、plan 依赖的 planning skill),此时列出依赖它的 skill,要先删它们;应用按固定名字直接运行的 skill(`resume-generation`、`refine-resume`、`extract-highlights`、`assistant`)没有别的副本可用时。

**路径安全在代码里把守**,不靠提示词:名字规则排除了 `..`、`/`、`.` 和绝对路径;拼出的目录必须正好是用户目录下的一层;写入和删除前用 `realpath` 确认目录和两个文件都不是符号链接、没有指向用户目录之外(创建目录后再查一次);`generated/` 和根目录的 `README.md` 写不了(前者是保留名,后者不符合名字规则);两个文件都有长度上限,保证 `read_skill` 的结果不超过框架 20000 字符的工具结果截断。

**用户目录与内置目录**:框架按根目录顺序加载(内置在前、用户在后),同种类同名时后加载的覆盖先加载的,所以**用户目录里的同名 skill 会取代内置的那份**;生成的 skill 永远不会取代人写的 skill。

| 情况 | 写入 | 删除 |
|---|---|---|
| 开发时(数据目录就是仓库根目录,用户目录 = 内置目录 = `skills/`) | 直接改 `skills/<名字>/` | 直接删 `skills/<名字>/` |
| 安装版(用户目录是 `<数据目录>/skills/`) | 写到用户目录;改内置 skill 时在用户目录生成一份取代它的副本,内置文件不动 | 只能删用户目录里的;删掉内置 skill 的副本后内置的那份重新生效 |

**两个注册表、两种视图**:框架每次加载都检查**所有** step skill 引用的工具。`assistant` 引用 skill 工具,而简历注册表里没有它们;反过来,其他 step skill 引用的简历工具也不在助手的注册表里。框架没有"把某个 skill 排除在外"的机制(`resolver.ts` 会把所有 step skill 都列为候选),所以在应用层用 skill 视图(`src/lib/agent/runtime.ts` 的 `withoutSkill` / `onlySkill`,包在 `SkillFs` 外面,只过滤根目录和 `generated/` 的目录列表)解决,框架不改:

- 生成、修改、提取的运行用 `withoutSkill("assistant")`:看不到 `assistant`,任务 0 的候选里也就没有它。
- 助手的运行用 `onlySkill("assistant")`:只加载 `assistant` 一个 skill,注册表里只有四个 skill 工具。这样即使别的 skill 坏了(运行会拒绝启动),抽屉仍然能用来修它;`list_skills` 等工具自己逐个目录加载,坏的那个只标为 `broken`。

```mermaid
sequenceDiagram
    participant U as 用户
    participant D as 助手抽屉
    participant A as POST /api/assistant
    participant R as AgentRuntime(只有 assistant skill)
    participant T as skill 工具
    participant F as skill 目录
    participant M as 强档模型
    U->>D: 发消息(可 @ skill)
    D->>A: message、mentionedSkills、最近 20 条对话
    A->>A: 本机检查、JSON、zod 校验、模型配置
    A-->>D: SSE 开始
    A->>R: runSingleTask("assistant", 输入, 对话)
    R->>M: skill 正文 + 对话 + 运行输入
    M-->>R: list_skills / read_skill
    R->>T: 执行
    T->>F: 逐个目录用 SkillStore 加载
    R-->>D: TOOL_INVOKED、TOOL_OBSERVATION
    M-->>R: write_skill { name, skillMd?, skillJson? }
    T->>T: 名字、路径、链接、加载规则检查
    alt 通过
        T->>F: 先写 SKILL.md,再写 skill.json
        T-->>R: { ok, written, note }
    else 不通过
        T-->>R: { error, problems }(什么都不写)
    end
    M-->>R: submit_result { reply }
    A-->>D: RUN_FINISHED { status, reply, usage, tasks }
    D->>D: 回复追加到对话
```

`assistant` 的正文同样只写固定的祈使句。它先读后写;说明要改什么后在同一轮里直接改,不再多问一轮确认;只有用户消息明确要求删除时才删;写入或删除后在回复里列出改动的每个文件。正文还写明了 owner 对**其他** skill 的长期规则,让它写出的 skill 继续满足内容测试的意图:skill 文件用英文;step skill 的正文是固定的祈使句;step skill 看到亮点的哪些列由 `toolArgs` 固定;页数要求只写在 `resume-one-page-fitting` 里。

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
| `RUN_STARTED` | 一次运行开始 | 按 plan 运行时 `{ plan }`,单任务运行时 `{ skill }` |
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

- 前端:生成接口以 SSE 流式返回(见第 10 节,`src/lib/agent/sse.ts`)。属于阶段 3。转发时:
  - `RUN_COMPLETED` **不转发**。浏览器收到的最后一个事件是应用层事件 `RUN_FINISHED`:它在后处理(终稿编译、附上检查结果)完成之后由生成接口发出,`seq` 为这次运行已见到的最大 `seq` 加 1,`data` 是后处理后的最终结果(第 10 节)。
  - 三种可能很大的字段只发字符串预览,最多 500 字符,超出以"…"结尾:`TOOL_INVOKED` 的参数 `args`、`TOOL_OBSERVATION` 的结果 `result`、`TASK_COMPLETED` 的任务结果 `output`。
  - 去掉 `runId`;每一帧里出现的密钥(原样或 JSON 转义后的形式)都替换成 `***`,作为最后一道防线。
  - 浏览器断开后,之后的发送都变成空操作;运行本身照常跑完,结果被丢弃。
- 控制台:每个事件一行。
- 文件:`<数据目录>/storage/agent/runs/<runId>.jsonl`,每个事件一行完整 JSON(工具结果不截断)。该目录不进 git。只在 `AGENT_LOG_RESULT_MAP` 开启时启用 **[我的判断]**,因为里面有个人信息。

### 8.3 工具钩子

进入钩子之前,先把该任务 skill 的 `toolArgs` 里固定的参数合并到模型给的参数上(6.2)。`TOOL_INVOKED` 事件记录的、钩子和参数校验看到的、工具执行时拿到的,都是合并后的参数。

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

随应用提供的 plan skill(`resume-generation`,`outputSkill` 为 `generate-resume`)正文的四步:分析 JD(JD 是链接时先抓取网页),提炼公司、职位、关键词和要求;列出经历和亮点简介,对照 JD 分析选定亮点;根据 JD 分析和选中的亮点按模板生成 Typst 简历;对照模板检查生成的源码是否符合模板。正文里**不提页数**:篇幅只由 knowledge `resume-one-page-fitting` 提出。

所有内置 skill 在仓库根目录的 `skills/` 下(随 npm 包发布,`skills/generated` 除外)。planning skill 名为 `planning`。随应用提供的 step skill:

| skill | 档次 | maxSteps | 工具 | 固定的工具参数(`toolArgs`) | 结果 | 引用的 knowledge |
|---|---|---|---|---|---|---|
| `analyze-jd` | fast | 3 | `fetch_url`(JD 是链接时恰好调一次,是文本时不调) | 无 | `company`、`role`(不能为空)、`keywords[]`、`requirements[]` | `resume-jd-reading` |
| `select-highlights` | standard | 4 | `list_experiences`(开头恰好调一次,只凭其中的亮点简介选) | 无 | `selections[]`(`experienceId`、`highlightId`、`reason`) | `resume-jd-reading` |
| `generate-resume` | strong | 12 | `get_template`、`get_highlights`、`get_profile`、`compile_document`、`list_supplementary_highlights` | `get_highlights.fields` = `title`、`resumeBullet`、`tags`、`skills` | `typstSource`、`company`、`role`、`explanation` | `resume-typst-writing`、`resume-bullet-writing`、`resume-one-page-fitting` |
| `review-resume` | fast | 3 | `get_template` | 无 | `issues[]`(不符合模板之处;符合时为空) | `resume-typst-writing` |
| `refine-resume` | strong | 12 | 同 `generate-resume` | 同 `generate-resume` | 同 `generate-resume` | 同 `generate-resume` |

`refine-resume` 不在 plan 里,只用于生成后的修改(第 10 节)。

预期模型规划出的图(实际以模型产出为准):

```mermaid
flowchart LR
    T1[1 分析 JD<br/>链接时先抓取] --> T2[2 选定亮点]
    T1 --> T3[3 生成简历]
    T2 --> T3
    T3 --> T4[4 检查]
```

各任务第一条消息的内容(框架 `buildMessages`:任务说明、运行输入、所依赖任务的结果):选定亮点只带 JD 分析,经历和亮点简介由它自己调 `list_experiences` 取一次;生成只带 JD 分析和选择结果,不再带整份经历概要,页面填不满时才调 `list_supplementary_highlights`(排除已用的 id)取未用的亮点,再按 id 用 `get_highlights`(固定的列)取回、按同一条 bullet 规则写入;检查只带生成结果(其中有 `typstSource`),自己调 `get_template` 取模板对照。

**bullet 怎么产生**:由 skill 文件决定,默认**沿用已保存的 bullet**。`generate-resume` 和 `refine-resume` 用 `toolArgs` 把 `get_highlights` 的 `fields` 固定为 `title`、`resumeBullet`、`tags`、`skills`,正文里固定一句"每条 bullet 直接使用 get_highlights 返回的该亮点的 resumeBullet 原文,只允许为贴近 JD 的用词做轻微的措辞调整,不得加入 resumeBullet 里没有的内容"。模型看不到 `fields` 参数,也没有机会改选 STAR 细节。想改成从 STAR-Q 重写,用户同时改这两个 skill 的 `skill.json`(换一组 `fields`)和正文里的那一句;具体写法只在 `skills/README.md` 里。

`generate-resume` 是最重的一步。它的 skill 正文要求模型:第一轮同时取模板、个人信息和选中的亮点 → 按模板填充内容 → 调 `compile_document` → 看是否报错、是否符合篇幅要求 → 修改 → 再编译,直到能编译且符合篇幅要求,然后提交;没有篇幅要求时能编译通过即达标;快到步数上限时提交最后一次编译通过的版本并说明还差什么。

篇幅要求不写在代码里。内置的默认做法是 `generate-resume` 和 `refine-resume` 引用 knowledge `resume-one-page-fitting`(`pageCount` 为 1 且 `fillRatio` 不低于 0.9)。不需要一页的用户去掉这条引用或改写它即可;`compile_document` 只如实返回页数和填充率,怎么用由 skill 决定。提交的 `typstSource` 是最后一次编译的源码:那次结果带 `sanitizedSource` 时用它,否则用提交编译的原文;应用在后处理里还会再做一次同样的自动修正。旧 `resumeGen.ts`(已删除)里 system prompt 的各条规则(数据隔离、尊重模板、Typst 转义等)迁入 knowledge `resume-typst-writing`,由 `generate-resume` 和 `refine-resume` 共同引用。

它取代旧的 `autoConverge.ts` 重试循环。旧的生成实现(`resumeGen.ts`、`autoConverge.ts`)已随模板分析一起删除(见 9.1)。

`analyze-jd` 自己取 JD,并且失败方式是确定的。`jdIsUrl` 为真时恰好调一次 `fetch_url`,之后不再调;为假时不调任何工具。它先判断拿到的是不是一份真正的职位描述(不是登录或验证码页、"职位已关闭"页、职位列表、只有导航或 cookie 说明的页面)。`fetch_url` 返回错误、内容不是职位描述、或 `jdText` 为空时,正文要求模型先用一句话说明原因(有工具报错时原样复述),再提交 `{"company": "", "role": "", "keywords": [], "requirements": []}`,之后每次被要求重新提交都只提交同样的内容。`role` 在结果格式里是 `minLength: 1`,空的 `role` 通不过,任务在用尽步数(3 步加一次强制提交)后以框架的"步数用尽且未提交合格的结果。"失败,下游任务全部被跳过,所以简历永远不会按一段错误信息去写。成功时的结果格式与以前相同(只是 `role` 不再允许为空),下游不用改。

应用(`failureMessage`,纯函数)只在 `analyze-jd` 以"步数用尽且未提交合格的结果。"失败时换成固定的提示:JD 是链接时"无法读取该链接的内容,请改为直接粘贴 JD 文本。";粘贴的文本为空时"没有提供 JD 正文,请粘贴 JD 文本或链接。";粘贴了非空文本时"无法从这段文字里识别出职位描述,请确认粘贴的是完整的 JD。"。`analyze-jd` 的其他失败(模型调用失败"模型调用失败:……"、任务超时、任务执行出错)照原样显示那个任务的错误,不换成 JD 提示。

```mermaid
flowchart TD
    F[运行失败] --> A{analyze-jd 失败了吗}
    A -- 否 --> R[显示运行的错误]
    A -- 是 --> E{错误是 步数用尽且未提交合格的结果}
    E -- 否 --> T[显示该任务自己的错误<br/>如 模型调用失败:……]
    E -- 是 --> L{JD 是链接}
    L -- 是 --> U[无法读取该链接的内容……]
    L -- 否 --> X{文本为空}
    X -- 是 --> N[没有提供 JD 正文……]
    X -- 否 --> J[无法从这段文字里识别出职位描述……]
```

运行结束后仍由代码做的事(不属于任何任务,`src/lib/agent/resumeWorkflow.ts`):

- 编译最终的 `typstSource`,得到页数和填充率,随结果返回给前端,仅作为信息显示(如"2 页")。不据此判定成败,也不提示用户去缩短或填充。编译不通过时说明后面加"最终源码未能编译:<错误>",运行仍算成功并返回源码。
- 附上 `review-resume` 的 `issues`(说明后面加"检查发现的问题:"和逐条列表)。`review-resume` 只检查源码是否符合模板(导入和开头的设置、用模板自己的函数写条目、没有额外的样式、没有残留的模板示例内容、各节顺序与模板一致),不再核对事实。
- 附上检查结果只在按 plan 生成时做,修改(`refine-resume`)时不做。它们都是按 skill 名字在结果表里找对应任务。用户改了流程导致某个任务不存在、失败或结果格式不对时,跳过对应的后处理,并在说明里注明跳过了什么,不报错。每一项后处理出错都只在说明里注明,不影响返回简历。

`review-resume` 的 `issues` 只附在说明后面给用户看,不触发自动修改 **[我的判断]**:图不能有环,自动返工属于以后的事。

### 9.1 模板分析删除

"分析模板"功能及其数据整体删除(owner 决定;原计划是停用并保留代码):它测的是"这个模板多少字能填满一页",而一页不再是系统要求,生成任务也改为靠实际编译结果自行调整。

- 模板页没有"分析模板"按钮和字数范围的显示;`/api/templates/[id]/analyze` 接口不存在了。
- 数据库的 `ResumeTemplate.calibration` 列也删除(owner 决定):迁移 `prisma/migrations/20261224120000_drop_template_calibration` 执行 `ALTER TABLE "ResumeTemplate" DROP COLUMN "calibration"`。`ResumeTemplate` 现在只有 `id`、`name`、`typstSource`、`isDefault`、`createdAt`、`updatedAt`。

阶段 3 实际删除或替换的:

| 位置 | 删掉的 |
|---|---|
| `/api/resume/generate` 路由 | 旧实现整体替换为只调用 `handleGenerate` 的接线 |
| 生成页 `/generate` | 多轮结果、"最佳一轮"、费用、"缩短到一页"与"填满空白"两个提示条和按钮、`sessionId` 续接 |
| 模板页 `/templates` | "分析模板"按钮和分析中状态、"单页容量估计"一行、对 `calibration` 的读取 |
| `/api/templates/[id]/analyze` 路由 | 整个文件 |
| `src/lib/agent/` | `templateCalibration.ts`、`autoConverge.ts`、`charRange.ts`、`resumeGen.ts` 整个文件 |
| `src/lib/agent/core.ts` | `extractAllFencedBlocks`、`extractFencedBlock`、`AgentTurnUsage`、`ZERO_USAGE`,以及 `AgentTurnResult` 的 `usage`、`structuredOutput` 字段(只有旧的生成代码用) |
| `src/lib/agent/typstServerCompile.ts` | `measureRealPageHeight`(只有模板分析用) |
| `src/lib/agent/templateSanitize.ts` | 对 `resumeGen.ts` 的类型 import,换成本文件的 `TemplatePersonalInfo` |
| 模板接口(`/api/templates`、`/api/templates/[id]`) | 源码变化时把 `calibration` 置空的写入(响应里也就不再有这一项) |
| `prisma/schema.prisma` | `ResumeTemplate.calibration` 列(新迁移删除) |
| `src/components/TypstPreview.tsx` | `TypstCompileInfo.fillRatio` 及其在浏览器里的测量 |

## 10. 接口

`POST /api/resume/generate`

处理函数在 `src/lib/agent/generateHandler.ts`,真实依赖的接线在 `generateDeps.ts`,路由文件只做转发。

请求体(zod,`generateBodySchema`):

| 字段 | 说明 |
|---|---|
| `jdText` | 去掉首尾空白;发起新的生成时不能为空,带 `refine` 时可以为空 |
| `jdIsUrl` | 布尔,缺省为假 |
| `templateId` | 必填 |
| `refine` | 可选。`{ currentTypstSource(非空), message(去空白后非空), history }`;`history` 是 `{ role: "user" \| "assistant", content }` 的数组,缺省为空,最多 200 条 |

检查顺序与错误(都是普通 JSON,流还没开始):

| 顺序 | 情况 | 响应 |
|---|---|---|
| 1 | 不是本机请求(与 5.5 相同的检查) | 403 `{ error: "只允许从本机访问。" }` |
| 2 | 请求头不是 `application/json` | 415 `{ error: "请求内容必须是 JSON。" }` |
| 3 | 请求体不合法 | 400 `{ error, issues }`:`issues` 只列字段名;`jdText` 为空时 `error` 是"JD 内容为空,请粘贴 JD 文本或链接。",其余是"请求内容不合法。" |
| 4 | 模型配置不完整 | 400 `{ error: "模型配置不完整,请先到设置页面填写。", missing }`,页面据此引导用户去设置页面 |
| 5 | 模板不存在 | 404 `{ error: "模板不存在。" }` |
| — | 读配置或查模板时出错 | 500 `{ error }` |

响应:SSE 流(`Content-Type: text/event-stream`,`Cache-Control: no-cache, no-transform`,`X-Accel-Buffering: no`)。每帧 `event: <类型>`、`data: <JSON>`,JSON 为 `{ type, seq, ts, taskIndex?, data }`。发送的事件类型:`RUN_STARTED`、`PLAN_READY`、`SKILLS_RESOLVED`、`TASK_STARTED`、`AGENT_THINKING`、`TOOL_INVOKED`、`TOOL_OBSERVATION`、`TASK_COMPLETED`、`RUN_FINISHED`(转发规则见 8.2)。最后一个事件永远是 `RUN_FINISHED`,`data` 是最终结果 `GenerationResult`(`src/lib/generationEvents.ts`,前后端共用):

| 字段 | 说明 |
|---|---|
| `status` | `succeeded` / `failed` |
| `error` | 失败原因(仅失败时) |
| `typstSource`、`company`、`role`、`explanation` | 仅成功时;`explanation` 已附上后处理的说明 |
| `pageCount`、`fillRatio` | 终稿编译的结果;取不到或失败时为 null |
| `usage` | `{ durationMs, inputTokens, outputTokens }` |
| `tasks` | 结果表的摘要,按序号:`index`、`title`、`skill`、`status`、`error?`、`durationMs`、`inputTokens`、`outputTokens`、`steps`,不含 `output` |

流开始之后的任何失败(包括运行本身抛出异常,此时 `error` 为"运行出错:<原因>")都通过 `RUN_FINISHED` 的失败状态传达。运行不等待浏览器:响应立即返回,运行在后台跑完。

**后续修改(`refine`)**(用户确认):用户在生成后继续提修改意见时,不重跑整个 plan,而是跑一个只有单任务的运行,同样以 ReAct 执行,使用 step skill `refine-resume`(配置见第 9 节)。应用只用这个固定名字的内置 skill 走单任务入口,名字写在代码里,从不取自请求或模型;生成的 skill 永远不会经单任务入口运行。运行输入是 `{ jdText, jdIsUrl, templateId, currentTypstSource, message }`,`history` 作为之前的对话传给框架(框架只取最近 20 条)。服务端不保存任何对话状态,这符合"只有当前窗口"的记忆定义。单任务运行不经过规划和任务 0,它唯一的任务序号是 1,标题就是 skill 名。

修改后要不要压回一页,由 `refine-resume` 的 skill 决定:它默认引用与 `generate-resume` 相同的篇幅 knowledge,用户改了那份 knowledge 或去掉引用,两处行为一起变。

前端(`/generate` 页面)的改造属于阶段 3 的范围:读取事件流,展示 plan、各任务状态、每步思考和工具调用。旧的显示逻辑(多轮结果、最佳一轮)删除。页面的具体样式和事件到界面的对应见 `docs/design/frontend.md` 第 3 节;浏览器端解析 SSE 的是 `src/lib/sseClient.ts` 和 `src/lib/generateClient.ts`,把事件折叠成页面状态的是 `src/lib/runView.ts`(每次运行的 `seq` 从 1 重新开始,所以 `RUN_STARTED` 总是重置页面状态)。

相对现在的界面变化:

- 去掉"缩短到一页"和"填满空白"两个按钮(用户指定):篇幅是 skill 里的配置,不是系统要求。用户仍可在对话里自己提这类要求。
- 不再有"多轮中选最佳一轮"的展示:新流程只有一个最终结果,中间的尝试体现在事件流里。
- 用量显示 token 和耗时,不显示费用。

`POST /api/experience/distill`(阶段 4)

处理函数在 `src/lib/agent/distillHandler.ts`,工作流在 `distillWorkflow.ts`,真实依赖的接线与生成接口共用 `generateDeps.ts`,路由文件只做转发。两个接口共用 `streamedRun.ts` 里的请求检查(`checkRunRequest`)和 SSE 流(`streamRunResponse`)。

请求体(zod,`distillBodySchema`):

| 字段 | 说明 |
|---|---|
| `experience` | `{ type: "intern" \| "project", title, org, rawInput }`;标题和公司名最多 500 字符,原文最多 50000 字符 |
| `message` | 去掉首尾空白,缺省为空字符串,最多 20000 字符;为空表示全新提取,此时 `rawInput` 不能为空 |
| `highlights` | 页面上当前的亮点,缺省为空,最多 50 条;缺的内容按空值补齐,`id` 不交给模型 |
| `mentionedIndexes` | 点名的亮点序号(非负整数),缺省为空;每个都必须小于 `highlights` 的条数 |
| `history` | `{ role, content }` 的数组,缺省为空,最多 200 条,每条最多 60000 字符(装得下一次提取时带原文的消息) |

检查顺序与错误同生成接口的前四步:403、415、400(`issues` 只列字段名;原文和消息都为空时 `error` 是"经历原文为空,请先粘贴经历描述。",其余是"请求内容不合法。")、400 `{ error, missing }`(模型配置不完整);读配置出错时 500。

响应:与生成接口相同的 SSE 帧和事件类型。最后一个事件 `RUN_FINISHED` 的 `data` 是 `DistillResult`(`src/lib/distillResult.ts`,前后端共用):

| 字段 | 说明 |
|---|---|
| `status` | `succeeded` / `failed` |
| `error` | 失败原因(仅失败时);结果格式不合格时为"提取结果的格式不正确,没有更新亮点。" |
| `reply`、`highlights` | 仅成功时;亮点字段名与保存的 `Highlight` 相同 |
| `usage`、`tasks` | 同生成接口 |

`POST /api/assistant`(阶段 6)

处理函数在 `src/lib/agent/assistantHandler.ts`,工作流在 `assistantWorkflow.ts`,真实依赖的接线在 `generateDeps.ts`(`defaultAssistantDeps`),路由文件只做转发。请求检查和 SSE 流与另两个接口共用 `streamedRun.ts`。

请求体(zod,`assistantBodySchema`):

| 字段 | 说明 |
|---|---|
| `message` | 去掉首尾空白后非空,最多 20000 字符 |
| `mentionedSkills` | @ 的 skill 名,缺省为空,最多 20 个;每个都必须符合 skill 名规则(去重后交给模型) |
| `history` | `{ role, content }` 的数组,缺省为空,最多 50 条,每条最多 20000 字符;抽屉只发最近 20 条 |

检查顺序与错误同生成接口的前四步:403、415、400(`{ error: "请求内容不合法。", issues }`,`issues` 只列字段名,不回显提交的内容)、400 `{ error, missing }`(模型配置不完整);读配置出错时 500。API key 不出现在任何事件、响应、日志或错误里(SSE 帧逐帧脱敏)。

响应:与生成接口相同的 SSE 帧和事件类型。最后一个事件 `RUN_FINISHED` 的 `data` 是 `AssistantResult`(`src/lib/assistantResult.ts`,前后端共用):`status`、`error?`、`reply?`(仅成功时)、`usage`、`tasks`。模型的结果先用 zod 校验成 `{ reply }`,不合格时为失败"助手的回复格式不正确。"。

`GET /api/assistant/mentionables`

返回抽屉 @ 自动补全的候选:`[{ id, label }]`,两者都是 skill 名,来自 skill 目录(与运行加载的同一组根目录,按名字去重、排序,加载不了的也列出,方便让助手修它)。不再有 `memory` 一项。只接受本机请求(403);读目录出错时 500。

`POST /api/assistant/new-session` 已删除:没有 CLI 会话要删,"清空对话"只清浏览器里的对话。

## 11. 类型

```mermaid
classDiagram
    class Tool {
      name
      description
      inputSchema
      access: read|write
      tags[]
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
      toolArgs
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
  generatedPolicy.ts      生成 skill 的工具隔离检查(按应用传入的标记策略)
  toolArgs.ts             skill 固定工具参数:对模型隐藏、调用时合并、加载时检查
  run.ts                  AgentRuntime 门面,把以上串起来
  index.ts                对外导出:显式列出的公开名字,其余(含 structuredCall.ts)为内部
skills/                   内置 skill(随 npm 包发布,generated/ 除外)
  README.md               只给人看的定制说明(加载器忽略,模型看不到)
  planning/               planning skill
  resume-generation/      plan skill(outputSkill: generate-resume)
  analyze-jd/ select-highlights/
  generate-resume/ review-resume/ refine-resume/
  extract-highlights/ assistant/                          step skill
  resume-jd-reading/ resume-bullet-writing/
  resume-typst-writing/ resume-one-page-fitting/
  star-q-extraction/ resume-highlight-extraction/         knowledge skill
src/lib/settings/
  envFile.ts              .env 文本的解析与按键更新(纯函数)
  llmSettings.ts          LlmSettingsStore、保存校验、测试连接
  handlers.ts             三个设置接口的处理函数
  settingsView.ts         设置页和导航栏用的纯函数
src/lib/agent/            框架之外的简历业务
  runtime.ts              路径、磁盘适配器(含 0600 的配置文件写入)、每次运行的运行时装配
  typstCheck.ts           编译并量出页数、填充率、字数
  resumeWorkflow.ts       发起生成 / 修改,以及运行后的后处理
  sse.ts                  框架事件转 SSE、预览截断、密钥脱敏
  streamedRun.ts          两个运行接口共用的请求检查和 SSE 流
  generateHandler.ts      POST /api/resume/generate 的处理函数
  distillWorkflow.ts      经历提取的一轮:单任务运行 extract-highlights 并校验结果
  distillHandler.ts       POST /api/experience/distill 的处理函数
  skillCatalog.ts         逐个目录用框架的加载器读 skill,标出来源和状态,用英文列出会让运行拒绝启动的问题
  assistantWorkflow.ts    助手抽屉的一轮:单任务运行 assistant 并校验结果
  assistantHandler.ts     POST /api/assistant 和 GET /api/assistant/mentionables 的处理函数
  generateDeps.ts         各处理函数的真实依赖接线(不含逻辑)
  tools/policy.ts         标记常量与隔离策略 RESUME_SKILL_POLICY
  tools/resumeData.ts     数据读取接口与 Prisma 实现
  tools/dataTools.ts      list_experiences、list_supplementary_highlights、get_highlights、get_profile、get_template
  tools/fetchUrl.ts       fetch_url
  tools/compileDocument.ts  compile_document
  tools/index.ts          buildResumeTools:把全部简历工具注册进一个 ToolRegistry(全部 read)
  tools/skillAdminTools.ts  助手的四个 skill 工具和 buildAssistantTools(只给助手运行用的另一个注册表)
  (Agent SDK 的 assistant.ts、core.ts 已在阶段 6 删除;旧的生成和模板分析代码已删除,见 9.1;starq.ts 已在阶段 4 删除)
src/lib/
  localOnly.ts            只接受本机请求的检查(设置接口和生成接口共用)
  generationEvents.ts     前后端共用:最终结果与 SSE 事件的类型和 zod schema
  sseClient.ts            SSE 文本解析
  generateClient.ts       发运行请求(streamRun;生成页用 streamGeneration)并逐条回调事件
  runView.ts              把事件折叠成页面状态的 reducer(按页面的最终结果格式生成)
  generatePageView.ts     生成页和进度面板用的纯显示函数
  distillResult.ts        前后端共用:经历提取的最终结果类型和 zod schema
  experienceDistill.ts    经历页发请求、拼请求体、处理结果的纯函数
  assistantResult.ts      前后端共用:助手一轮的最终结果类型和 zod schema
  assistantChat.ts        助手抽屉发请求、拼请求体、读写本地对话、处理结果的纯函数
src/components/RunProgress.tsx         进度面板(纯展示)
src/app/settings/page.tsx              设置页面
src/app/api/settings/llm/route.ts      GET、PUT
src/app/api/settings/llm/test/route.ts POST
src/app/api/resume/generate/route.ts   只调用 generateHandler
src/app/api/experience/distill/route.ts  只调用 distillHandler
src/app/api/assistant/route.ts           只调用 handleAssistant
src/app/api/assistant/mentionables/route.ts  只调用 handleMentionables
src/components/AssistantDrawer.tsx       助手抽屉(全局挂载)
src/app/generate/page.tsx              生成页
src/app/experience/page.tsx            经历页
<数据目录>/.env                         模型配置(权限 0600)
<数据目录>/skills/                      用户修改的和 generated/
<数据目录>/storage/agent/               plan-cache/<plan 名>.json、runs/<runId>.jsonl
```

## 13. 依赖

- 依赖:`openai`(新增)、`zod`、Prisma、现有的 `typstServerCompile.ts`、`typstOutput.ts`、`templateSanitize.ts`、`dotenv`(已有依赖,用于读写配置文件)。
- 被依赖:`/api/resume/generate`、`/api/experience/distill`、`/api/assistant`;之后的阶段 5。
- 阶段 6 移除了 `@anthropic-ai/claude-agent-sdk`(owner 同意):应用里已没有任何东西用 Agent SDK 或 Claude Code。
- 数据库结构只有一处变化:删除 `ResumeTemplate.calibration` 列(9.1);其余不变。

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
- 模板分析功能停用;其他不用的代码全删:用户指定(后来 owner 决定连同代码整体删除,见本节末尾)。
- 对话沿用现有的 `chatHistory` 字段,只存用户可见的对话,保存时写入:对话不需要新的表或列;内部过程属于日志而非对话。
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

以下是阶段 3 的决定(计划的 Open decisions 1 到 8、owner 的要求、实现中与原文不一致之处):

- 工具带标记(`network`、`personal-data`),框架按应用传入的 `GeneratedSkillPolicy` 限制生成的 skill:只读、不混用两类工具、含 `network` 工具的生成 skill 所绑定的任务不依赖用了 `personal-data` 工具的任务;人写的 skill 不受限(计划 Open decision 4):防止模型生成的 skill 把个人数据发到网上,同时框架不含业务标记名。
- `compile_document` 也标 `network`:Typst 编译器按源码里的 `@preview` 包名联网下载,源码里可能带个人数据。
- 生成的 skill 在每次加载时复查工具限制,命中 plan 缓存时复查依赖规则:`generated/` 下的文件可能被人改过;缓存键不含策略本身。
- 工具标记计入 plan 缓存键(7.3 原文只写了名字和权限):改了标记,按旧标记校验过的绑定必须作废。
- 新增 skill 配置 `toolArgs`,在 `skill.json` 里固定工具的顶层参数:模型看不到这些参数,调用时固定值覆盖模型给的值,加载时检查,生成的 skill 不能带(owner 要求):bullet 怎么产生要由用户改 skill 文件决定,不由模型在运行时决定,而且模型不得改动自己的指令。
- 固定参数在钩子和校验之前合并,`TOOL_INVOKED` 记录合并后的参数:事件和日志反映工具真正收到的参数。
- 内置默认沿用已保存的 bullet(`generate-resume`、`refine-resume` 固定 `fields` 为 `title`、`resumeBullet`、`tags`、`skills`),`select-highlights` 只凭简介选、不取细节(计划 Open decision 8,默认做法由 controller 选定并告知 owner;简介现在由它自己调一次 `list_experiences` 取得,见下文删除 `survey-experiences` 一条):改做法只需改 skill 文件;选亮点用不到细节。
- 给用户的定制说明只放在 `skills/README.md`,`SKILL.md` 正文只写固定的祈使句:正文会原样成为 system prompt,任何"你可以选择"或"如何修改"的文字都会邀请模型改动自己的指令。
- 一页要求只写在可去掉的 knowledge `resume-one-page-fitting` 里(`pageCount` 1、`fillRatio` ≥ 0.9),plan 正文和其他 skill 不提页数,代码和界面不判断页数(owner 再次确认):不同用户对篇幅的需求不同。原第 9 节 plan 正文里的"生成一页简历"因此去掉。
- `get_experience { id }` 换成按亮点取的 `get_highlights { ids, fields }`,`fields` 必填,是亮点九个内容列的子集;`list_experiences` 的亮点简介加 `summary`(owner 要求):选择和取材都以亮点为单位,取哪些列由 skill 决定。
- `get_highlights` 不返回经历的 `rawInput`、`chatHistory`、`sessionId`(计划 Open decision 5):原始笔记未经核实,另两项是内部数据,旧流程也没给模型看。
- `resumeGen.ts` 的 system prompt 规则(数据隔离、尊重模板、Typst 转义)放进 knowledge `resume-typst-writing`,由 `generate-resume` 和 `refine-resume` 共同引用(计划 Open decision 6,原文写的是放进 `generate-resume` 正文):放在正文里,修改时会丢规则。
- 旧规则"工作经历优先于项目"放进 `resume-jd-reading`;"默认原样使用 `resumeBullet`"不放进任何 knowledge,只由固定参数和 `generate-resume`/`refine-resume` 正文里的固定句子表达(controller 裁定 C6):前者是选择规则,后者是 bullet 的产生方式,必须只由 skill 文件决定。
- 内置 knowledge 实际叫 `resume-jd-reading`、`resume-bullet-writing`、`resume-typst-writing`、`resume-one-page-fitting`(原文写的是"读 JD""生成""压一页"):按内容命名。
- 新增 step skill `refine-resume`(strong,工具、固定参数、结果格式、引用都同 `generate-resume`):第 10 节要求修改走单任务运行。
- 应用只用写死在代码里的 `refine-resume` 走单任务入口(controller 裁定 D3):依赖规则只检查 plan 运行,生成的 skill 不能绕过它。
- ~~plan 第 5 步(生成)也接收第 3 步的经历概要,第 6 步(检查)接收第 4 步的选择~~(已由下面三条取代)。
- 生成任务不再带整份经历概要,改为按需调用的工具 `list_supplementary_highlights`(传入已用的亮点 id,返回其余亮点的简介):owner 实测最近一次生成约 237k 输入 tokens,其中 `generate-resume` 4 次调用占 143k(约 60%),每次调用都重复带着整份概要,而它只在页面填不满时才用得上(owner:"经历库概要:做成一个按需调用的工具……只有页面填不满时模型才去取")。`generate-resume` 和 `refine-resume` 正文固定一句:只有编译结果按篇幅要求填不满时才调用它,其他情况一律不调用;`resume-one-page-fitting` 的第 2、3 档填充改为用它取未用的亮点(第 1 档不调用)。`refine-resume` 也拿到这个工具:它同样按篇幅要求检查并填充,原先却拿不到任何未用的亮点;它通常不知道简历上已有哪些 id,所以排除列表只写运行输入或对话里点名的 id,并且不加入内容已在当前源码里的亮点。
- `compile_document` 只在自动修正真的改动了源码时才返回 `sanitizedSource`:原先每次编译都把整份源码原样回传,在多轮编译里反复计入输入。`DocumentCheck.sanitizedSource` 改为可选,`resumeWorkflow.ts` 用 `compiledSource` 取"修正后的源码,没改动时用原文"。
- 删除 step skill `survey-experiences`,`select-highlights` 拿到 `list_experiences` 并固定为开头恰好调一次:那一步只是让模型把工具结果原样抄一遍(实测输入 12k、输出 8.4k tokens),抄写还可能抄错 id;个人信息选择步骤用不到,生成步骤自己会取。plan 从六步变成五步:读取 JD → 分析 JD → 选定亮点 → 生成 → 检查(后来又变成四步,见下面合并读取与分析一条)。
- `review-resume` 只检查是否符合模板,唯一的工具是 `get_template`,去掉固定参数,引用改为 `resume-typst-writing`(模板规则在那里),只依赖生成步骤:owner 实测它 2 次调用占 50k 输入(约 21%),而事实核对在生成时已由数据隔离规则和固定的 bullet 句子把守(owner:"只检查是否符合template。信息就不差了")。结果格式 `issues: string[]` 不变,`resumeWorkflow.ts` 照旧把它附在说明后面。
- ~~`read-jd` 遇到空 JD 或 `fetch_url` 出错时确定地失败(提交空 `jdText`,`fetch_url` 最多调一次),应用把任何 `read-jd` 失败换成固定的中文提示~~(已由下面合并读取与分析一条取代)。
- 删除 step skill `read-jd`,读取并入 `analyze-jd`:`analyze-jd` 拿到 `fetch_url`(链接时恰好调一次,文本时不调),先判断是不是职位描述,不是、抓取出错或 JD 为空时提交空的 `role`(结果格式里 `minLength: 1`)确定地失败,每次重新提示都提交同样的内容;`maxSteps` 3(抓取、提交、一次重试)。plan 从五步变成四步:分析 JD → 选定亮点 → 生成 → 检查。原因:最近一次真实运行里 `read-jd` 只是让模型把抓到的网页原样再输出一遍,花了 7115 个输出 tokens、21 秒。失败机制沿用 `read-jd` 的"空的必填字符串 + `minLength: 1`",放在 `role` 上:真正的职位描述总会写明招的是什么职位,`company` 读不出来时仍允许为空。
- 失败提示改为看 `analyze-jd`:只在它以框架的"步数用尽且未提交合格的结果。"失败(也就是提交被拒)时按输入换成三句固定提示之一(链接、空文本、非空文本各一句,最后一句是新加的"无法从这段文字里识别出职位描述,请确认粘贴的是完整的 JD。");其余错误(模型调用失败、超时、执行出错)照原样显示该任务的错误:以前任何 `read-jd` 失败都显示"无法读取该链接……",模型调用出错时会误导用户。这句框架错误没有从框架导出,`resumeWorkflow.ts` 里另写一份常量,`builtinSkills.test.ts` 用真实框架跑一次被拒的 `analyze-jd` 来保证两边一致。
- 删除生成后的关键词覆盖检查(`keywordCoverage.ts` 及其在 `resumeWorkflow.ts` 里的调用、"已跳过关键词覆盖检查……"说明和 `WorkflowDeps.data`),owner 决定("去掉这个检查吧。老一套的东西不用兼容"):不保留、不做兼容。
- SSE 不转发 `RUN_COMPLETED`,后处理完成后由生成接口发应用层事件 `RUN_FINISHED`,带后处理后的最终结果(计划 Open decision 2;原文第 10 节叫 `run_finished`):后处理(终稿编译、附上检查结果)发生在 `RUN_COMPLETED` 之后。
- 浏览器收到的工具参数、工具结果、任务结果都截成 500 字符的预览(原文 8.2 只写了工具结果):避免整份源码和个人数据塞进页面;完整内容只在 JSONL 日志里。
- SSE 的每一帧都把密钥替换成 `***`:框架的模型客户端已脱敏,这是对工具报错和异常文字的最后一道防线。
- 后处理的检查结果只在按 plan 生成时做,修改时不做;终稿编译不通过时运行仍算成功,说明里写明编译错误:修改流程没有 `review-resume` 任务;用户不应因编译错误丢掉整份稿子。
- "测试连接"只测已保存的配置,表单有改动时禁用(计划 Open decision 3):密钥不在浏览器里,无法测未保存的值。
- "从历史记录打开一份已保存的简历继续修改"本阶段不做,5.6 节那句标为未实现(计划 Open decision 1,owner 确认):历史页没有入口,`PLAN.md` 阶段 3 也没列。
- 浏览器中途关闭页面不取消运行,服务端跑完后丢弃结果,页面提示"请勿离开页面"(计划 Open decision 7):框架没有取消机制。
- 设置接口和生成接口只接受本机请求(`Host` 为回环地址、`Origin` 与之一致,否则 403):`next dev` 默认监听所有网卡,局域网或 DNS 重绑定的网页可以改接口地址把密钥发走,或用用户的密钥跑生成。
- 已保存密钥时更换接口地址必须重新输入密钥:即使请求绕过了本机检查,也不能把已保存的密钥指向别的服务器。
- 设置接口和生成接口对非 JSON 请求返回 415,400 只列字段名不回显值:防止跨站表单绕过预检;提交的值里可能有密钥。
- 配置文件经排他创建的 0600 临时文件写入再改名,最后再设一次 0600:文件里有密钥,不能复用残留或并发的临时文件,也不能沿用目标文件原来较宽的权限。
- 配置值写成单引号形式,含单引号、换行或控制字符的值拒绝保存:dotenv 的单引号内是字面量,不需要转义;这些字符会破坏文件或注入新行。
- 读取配置时返回整个进程环境再叠加文件值,文件里出现的键(即使为空)优先(controller 裁定 C4;原文 5.1 写 `AGENT_` 开关只从环境变量读):这样 `parseAgentFlags` 仍能看到 `AGENT_*` 和 `NODE_ENV`;开发时那个文件就是 Next.js 已载入的仓库 `.env`,效果相同。
- `fetch_url`:按名字拒绝 `localhost`/`*.localhost`,IP 字面量去掉方括号后检查,域名解析出的每个地址都必须是公网地址,每一跳重新检查,最多 5 次重定向,整次调用 15 秒、正文 2000000 字节、只收网页和纯文本,去 HTML 的正则限定为线性时间:JD 链接可能重定向到内网或本机;恶意页面不能拖垮或卡住服务端。
- 接受 `fetch_url` 的 DNS 重绑定窗口(检查与连接之间域名会再解析一次),只在代码和文档里注明:平台的 fetch 不能固定 IP,解决需要新依赖。
- 已知限制:模型不能用已存在的生成 skill 的名字重新生成一个 skill,保持现状:"生成的 skill 只能用新名字写入 `generated/`"是保护人写 skill 不被遮蔽或覆盖的规则,本阶段不削弱。
- 每次运行新建一个 `ToolRegistry` 和一个 `EventBus`,全部工具注册在同一个注册表里:运行之间不共享状态;skill 校验每次都检查所有 step skill 引用的工具。阶段 6 起,简历的全部工具仍在同一个注册表里;助手运行另用只有四个 skill 工具的注册表,并且只加载 `assistant` 一个 skill(见下)。
- 模板分析功能及 `calibration` 列整体删除(owner 决定):删除的是 `/api/templates/[id]/analyze` 路由、`templateCalibration.ts`、`autoConverge.ts`、`charRange.ts`、`resumeGen.ts`,`core.ts` 里只给旧生成代码用的 `extractFencedBlock`、`AgentTurnUsage`、`ZERO_USAGE` 和 `AgentTurnResult.usage`/`structuredOutput`,`typstServerCompile.ts` 的 `measureRealPageHeight`,模板接口对 `calibration` 的置空写入,以及数据库的 `ResumeTemplate.calibration` 列(迁移 `20261224120000_drop_template_calibration`);此前阶段 3 还删除了旧的生成路由实现、生成页的多轮结果与两个篇幅按钮、模板页的分析 UI、`TypstCompileInfo.fillRatio` 及其测量、`core.ts` 里没人用的 `extractAllFencedBlocks`(见 9.1)。原计划是保留模板分析代码并标 deprecated;owner 改为删除,因为一页不再是系统要求,这套代码和数据不会再用上。
- ~~助手抽屉仍用 Agent SDK,`.claude/skills/` 一个也没删~~(阶段 6 已迁移并删除,见下)。阶段 3 时经历提取也还用 Agent SDK,阶段 4 已迁移(见下)。
- 经历提取改走框架,HTTP 调用设置页配置的模型(阶段 4,owner 要求"我要 http call",并抱怨原来"用的什么模型,过程中没有一点提示"):每轮是 `extract-highlights` 的单任务运行,进度通过与生成页相同的 SSE 事件和进度面板显示,任务行标出所用的模型档次。同一步删除了 `starq.ts`(及其测试)和 `POST /api/experience/distill/new-session`:没有 CLI 会话要删了,"清空对话"只清页面上的对话。
- 经历提取不再写 `Experience.sessionId`;该列与 `GeneratedResume.sessionId` 随后由迁移 `20261225090000_drop_session_ids` 删除(owner 决定:没有代码读写,旧值无用)。
- 经历提取每轮都把原文 `rawInput` 放进运行输入,而不只在第一轮:旧流程靠 CLI 会话记住原文,现在服务端不存对话,清空过对话或只发最近 20 条时模型仍要能核对原文,"不编造"才有依据。
- 经历提取的 `history` 每条最多 60000 字符,而不是与消息相同的 20000:提取那一轮存进对话的用户消息带着整段原文(最多 50000 字符),否则下一轮会被 400 拒绝;页面只发最近 20 条(框架也只用这么多),不会撞上 200 条的上限。
- 点名的亮点序号超出当前列表时 400,而不是悄悄忽略:页面已经去掉了无效的序号,服务端收到就说明请求有误。
- 结果里的亮点不保留 `id`,保存时按新行写入(与阶段 4 之前相同):模型提交的是完整列表,无法可靠对应到原来的行。
- 生成和提取两个接口的请求检查和 SSE 流抽成 `streamedRun.ts`,进度面板的 reducer 改为按结果格式生成(`createRunViewReducer`),浏览器端的流读取抽成 `streamRun`:两条流程的事件和检查完全相同,只有最终结果的格式不同。
- 进度面板的任务行加上模型档次("强档模型"等,取自 `TASK_STARTED` 的 `modelTier`),生成页也一样:owner 要看到用的是哪个模型;具体模型名在设置页里,事件里只有档次。
- 新增的 step skill 会出现在 plan 运行时任务 0 的候选列表里,并改变 plan 缓存的键:生成流程会重新规划一次;`extract-highlights` 的说明只针对经历原文,不会被绑定到生成流程的任务上。
- ~~`core.ts` 仍被 `typstServerCompile.ts` 引用~~(阶段 6:`typstServerCompile.ts` 改为直接用 `process.cwd()`,`core.ts` 已删除)。
- 发给模型的文字(skill、代码里的 prompt、工具说明和给模型的反馈)一律用英文;给用户看的文字保持中文(owner 决定)。
- `extract-highlights` 在首次提取时先按固定规则给原文分类(owner 要求"如果判断输入的经历描述已经是bullet point了,就直接用,不用再生成新的bullet point"):每个"写好的 bullet"(一行一条、一句话、以动作或名词短语开头、能直接放进简历)成为一个亮点,`resumeBullet` 逐字照抄(只去掉列表符号和首尾空白、把折行接回),STAR-Q 只取这句话写到的内容;叙述性的部分照旧完整提取;混合时分别处理,只补充某条 bullet 的叙述不另成亮点、不改那条 bullet。改写时照抄的 bullet 只在用户明确要求时才改。knowledge 里"打磨/改写 bullet""190 字符上限"的说法与此冲突,在本 skill 的 Constraints 里加一句"本规则优先",不改 knowledge(它们也服务于生成简历)。`skill.json` 不变(`maxSteps` 仍为 3,说明不变,避免无谓地改变 plan 缓存的键)。
- 抽屉可以改 skill(owner 裁定 D6,原话:"skill 只能由你自己在背后修改,不能让模型改指令,也不能有任何工具去写 skill 文件.这个只适用于除了抽屉助手之外的其他路径。抽屉助手随便改。把助手迁移到新框架上。"):助手抽屉是唯一能读、写、删 skill 文件的路径;其余路径维持原规则。
- 助手的四个工具放在单独的注册表(`buildAssistantTools`),`buildResumeTools` 不变、全部 `read`:只有助手的运行用这个注册表建,生成、修改、提取的运行和生成的 skill 在任何情况下都引用不到写 skill 的工具;把写工具放进共用的注册表,就只能靠"生成 skill 不能用 write 工具"这一条规则挡住,而人写的 step skill 不受那条规则约束。
- 用 skill 视图而不是改框架来解决"每次加载都检查所有 step skill 的工具":简历运行看不到 `assistant`(`withoutSkill`),助手运行只看到 `assistant`(`onlySkill`);框架没有排除某个 skill 的现成机制(`resolver.ts` 把所有 step skill 都列为候选),这样不用改框架,`assistant` 也不会成为任务 0 的候选。助手运行只加载自己,是为了别的 skill 坏掉时抽屉仍然能用来修。内容测试的运行同样按名字套用视图,其他 skill 的检查没有放宽。
- `write_skill` 的检查在应用层用英文重写了框架的工具、引用、结果格式、`toolArgs` 和 plan 检查(`skillCatalog.ts`),种类的 schema 仍交给框架的 `SkillStore` 加载:框架的问题描述是中文,而模型读的一律英文;测试对照框架对同一组 skill 报告的问题数,防止两边走样。框架的 skill 名规则 `GENERATED_NAME_PATTERN` 没有导出,在 `skillCatalog.ts` 里抄了一份并注明出处。
- 只拒绝写入新引入的问题:已经坏掉的 skill 不挡别的写入,否则抽屉无法用来修复它。
- 用户目录与内置目录不同时,改内置 skill 是在用户目录里写一份同名副本(只给了一个文件时另一个从内置复制),内置文件从不改动;框架让用户目录里同种类的同名 skill 取代内置的那份,所以不需要改框架。种类不同的同名 skill 不会取代(框架按种类分别合并),因此拒绝。
- 应用按固定名字直接运行的四个 skill(`resume-generation`、`refine-resume`、`extract-highlights`、`assistant`)没有别的副本时不能删:删了对应的页面就坏了。允许改 `assistant` 自己(按 skill 工具检查):"抽屉助手随便改"。
- `SKILL.md` 最多 14000 字符、`skill.json` 最多 4000 字符:`read_skill` 一次返回两个文件,JSON 转义后要在框架 20000 字符的工具结果截断以内,否则模型读到的是截断的正文,再写回就会丢内容。现有最长的 `SKILL.md` 约 9600 字符。
- 删除不需要额外确认:skill 正文规定只有用户消息明确要求删除时才调用 `delete_skill`;改写在同一轮内完成,不多问一轮(owner 要求"抽屉助手随便改")。
- 抽屉的对话只存在浏览器 `localStorage`(`resume-agent:assistant-drawer`,只存 `messages`,旧格式里的 `sessionId` 读入时丢弃),每次请求带最近 20 条;服务端接受最多 50 条,比经历接口的 200 条更紧,因为抽屉从不保存长对话。
- 删除 `.claude/skills/` 和 `package.json` `files` 里的 `.claude/CLAUDE.md`、`.claude/skills`:没有代码再加载它们,其内容已提取到 `skills/`。`.claude/CLAUDE.md` 和 `.claude/settings*.json` 不动(controller 裁定:它们配置的是开发用的 Claude Code 会话,不是应用),但 `.claude/CLAUDE.md` 里关于"抽屉会话加载这个文件"的描述已经过时。
- 经历接口不再接收和转写 `sessionId`(`experienceInputSchema` 和两个路由):那是 CLI 会话的残留。`Experience.sessionId`、`GeneratedResume.sessionId` 两列已没有代码读写,数据库结构不动(删列需要迁移 owner 的数据库,单独决定)。
- 迁移后清理无用代码(owner:"扫描仓库,删除所有没用的代码"):删除没人用的导出 `LLM_ENV_KEYS`、`planner.ts` 对 `DEFAULT_MAX_ATTEMPTS` 的重复导出(框架内部从 `structuredCall.ts` 取),以及从未被 import 的依赖 `uuid`(Prisma 的 `@default(uuid())` 由 Prisma 自己生成,不用这个包)。用导入图和 `tsc --noUnusedLocals --noUnusedParameters` 核对过,其余文件、导出、路由、组件、样式都有使用者。

## Open questions

等 owner 或最终审查决定:

1. `generate-resume`/`refine-resume` 的"轻微措辞调整"是否允许把亮点自己 `skills` 列表里的技术名词补进 bullet(`resume-bullet-writing` 的关键词例外与固定句子"不得加入 resumeBullet 里没有的内容"看起来冲突)。
2. 失败的 `analyze-jd` 要先用完自己的步数上限(3 步加一次强制提交)才失败;框架可以考虑在连续几次不合格的提交后直接结束任务。
3. ~~任何 `read-jd` 失败都显示"无法读取该链接的内容……",即使真正的原因是模型调用出错~~(已解决:只有提交被拒才换成 JD 提示)。
4. `review-resume` 的发现只作为一段文字附在说明后面("检查发现的问题:"),界面上没有单独展示,也不触发修改;是否足够。(实现前的审查记录说"不展示给用户",实际代码已附在说明里。)
5. ~~关键词覆盖检查附在说明后面的那段是英文~~(检查已删除)。
6. `get_highlights` 的工具说明仍列出"可选的列",而在固定了 `fields` 的 skill 里模型看不到这个参数。
7. ~~`src/lib/settings/llmSettings.ts` 的 `LLM_ENV_KEYS` 是没人用的导出~~(已删除)。
8. 生成接口拒绝超过 200 条的 `history`(400);对话非常长时页面会收到这个错误,而不是只发最近的若干条。
9. 设置页、生成页、模板页的新界面除 owner 外还没有人在浏览器里核对过。
10. ~~`.claude/skills/` 里的旧 skill 是现在删还是等阶段 6~~(阶段 6 已删除)。
11. 经历页的新界面(流式进度、缺配置提示)除 owner 外还没有人在浏览器里核对过。
12. 助手抽屉的新界面和 `assistant` skill 还没有在浏览器里、用真实模型试过(只有单元测试和对运行中的开发服务器的只读接口检查)。
13. ~~`Experience.sessionId`、`GeneratedResume.sessionId` 两列已无人使用,是否写迁移删除。~~ 已删除(owner 决定)。
14. `.claude/CLAUDE.md` 仍说抽屉会话会加载它和 `.claude/skills/`,已过时;按 controller 裁定未改动。
