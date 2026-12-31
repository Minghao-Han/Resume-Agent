# 内置 skill 说明(只给人看)

这个文件不是 skill:加载器只把含 `skill.json` 的子目录当作 skill,根目录下的普通文件会被忽略,所以这里的内容不会进入任何模型的提示词。

## 目录是什么

每个子目录是一个 skill,由 `skill.json`(配置)和 `SKILL.md`(正文,作为首轮 user 消息里的任务指导)组成。按 `skill.json` 里的 `kind` 分四类:

| 类型 | 目录 | 作用 |
|---|---|---|
| planning | `planning` | 告诉模型怎样把一段自然语言流程拆成任务(plan)。 |
| plan | `resume-generation` | 用自然语言写的"按 JD 生成简历"流程。`outputSkill` 指定由哪个 step skill 给出最终结果(`generate-resume`)。 |
| step | `analyze-jd`、`select-highlights`、`generate-resume`、`review-resume`、`refine-resume`、`extract-highlights`、`assistant` | 具体执行一个任务:可用的工具、模型档位、最多步数、结果格式,以及固定的工具参数(`toolArgs`)。`refine-resume` 用于在生成后按用户的要求修改简历;`extract-highlights` 是经历页(`/experience`)每一轮提取或对话所跑的 skill;`assistant` 是助手抽屉(点导航栏的"助手"按钮打开)每一轮所跑的 skill。 |
| knowledge | `resume-jd-reading`、`resume-bullet-writing`、`resume-typst-writing`、`resume-one-page-fitting`、`star-q-extraction`、`resume-highlight-extraction` | 写作知识。step skill 在 `references` 里列出可查条目。模型先看到名称和短说明，需要时调用 `read_knowledge` 读取正文，可一次读取多份。后两份(STAR-Q 拆分、找亮点与核实)只给 `extract-highlights` 用。 |

**怎样改**:最简单的是点导航栏的"助手"按钮,在助手抽屉里用对话让它改(见下文「助手抽屉」);也可以手动改文件。安装版不要直接改这里的文件(升级时会被覆盖)。把要改的 skill 目录整个复制到数据目录(`RESUME_AGENT_DATA_DIR`)的 `skills/` 下再改;数据目录里的 skill 与内置 skill 同名时,数据目录里的那份生效。从源码运行且没有设置数据目录时,数据目录就是仓库根目录,直接改这里即可。

模型在规划时为流程里没有现成 skill 的步骤生成的新 skill 放在数据目录的 `skills/generated/` 下,不会覆盖人写的 skill。

改完不用重启,下次运行时生效。

## 生成流程的四步

`resume-generation` 的流程是:分析 JD(`analyze-jd`,JD 是链接时先抓取网页)→ 选定亮点(`select-highlights`)→ 生成简历(`generate-resume`)→ 检查(`review-resume`)。

- 应用先抓取 JD URL，读取经历清单、个人资料和模板。抓取失败时直接提示粘贴 JD 正文。粘贴文本时直接交给分析步骤。
- **分析 JD**判断应用提供的文本是否为单个职位的描述，提取公司、职位、关键词和要求。不符合要求的文本会终止后续步骤。
- **选定亮点**用应用提供的经历简介和 JD 分析挑选素材。应用按选中的 ID 读取详细亮点，与模板和个人资料一起交给生成步骤。
- **生成简历**按模板和已保存的 bullet 写首稿。只有首稿偏短时，才调用 `list_supplementary_highlights` 查询从本次经历清单筛出的候补。
- **检查**对照应用提供的模板和生成后的源码，报告模板符合性问题。
- 生成和对话修改都把补丁交给 `compile_resume_draft`。初稿用 `*** Add File: resume.typ` 和全 `+` 行。修改用 `*** Update File: resume.typ` 和无行号的 `@@` 补丁块，后续补丁通过草稿 ID 指定基准。初稿编译可本地尝试几组模板段距，最终提交草稿 ID。

## bullet 怎么产生,怎么换成从 STAR-Q 重写

默认做法是**沿用已保存的 bullet**:`generate-resume` 和 `refine-resume` 只取回每个亮点的标题、已保存的 bullet(`resumeBullet`)、标签和技术栈,并按原文使用 bullet,只做贴近 JD 的轻微措辞调整。

要改成**根据 STAR-Q 内容重新撰写 bullet**，把读取列改为 `title`、`situation`、`task`、`action`、`result`、`quantify`、`tags`、`skills`。初次生成的列在 `src/lib/agent/resumeWorkflow.ts` 中配置，对话修改的列在 `refine-resume/skill.json` 的 `toolArgs.get_highlights.fields` 中配置。同步修改两个 skill 的写作规则，让模型根据这些字段组织事实。

## 怎么关闭"压到一页"

篇幅要求只写在 knowledge `resume-one-page-fitting` 里。两种做法任选其一:

- 从 `generate-resume` 和 `refine-resume` 的 `skill.json` 的 `references` 里去掉 `"resume-one-page-fitting"`。去掉后能编译通过即算完成,不再检查页数和填充率。
- 或者改写 `resume-one-page-fitting/SKILL.md` 开头的页数与填充率要求。首次生成的目标是一页、填充率达到 97%–100%，对话修改保留 90% 的下限。

## 经历提取(`extract-highlights`)怎么改

经历页点"提炼亮点"(已有亮点时是"重新提炼")或在对话里发消息时,应用总是跑 `extract-highlights` 这一个 skill(名字写在代码里),不经过规划。

- **换模型档位**:改 `extract-highlights/skill.json` 的 `modelTier`(`fast`、`standard`、`strong`,对应设置页的快速 / 标准 / 强模型)。默认是 `strong`。
- **步数**:`maxSteps` 默认 3。这个 skill 没有工具,一次合格的提交一步就结束,多出的步数只用来在提交格式不合格时重试。
- **提取的规矩**(怎么拆亮点、怎么量化、怎么写技能名):改 `star-q-extraction/SKILL.md` 和 `resume-highlight-extraction/SKILL.md`;bullet 的写法在 `resume-bullet-writing/SKILL.md`,它同时影响生成简历。
- **每轮的做法和回复的内容**:改 `extract-highlights/SKILL.md`。
- **已经写好的 bullet 原样保留**:点"提炼亮点"时,模型先按固定规则判断原文:一行一条、一句话说一件事、以动作或名词短语开头、可以直接贴进简历的,算"写好的 bullet",每条变成一个亮点,`resumeBullet` 一字不改(只去掉行首的列表符号和多余空白,把折行接回一行),只根据这句话补标题和 STAR-Q,原文没说的留空;成段的叙述、日志、笔记才走完整的提取和改写。两种混在一起时分别处理,只补充某条 bullet 的叙述只用来补那条的 STAR-Q,不改它的 bullet。之后在对话里,保留下来的 bullet 只有你明确要求改写时才会改。要改这个行为,改 `extract-highlights/SKILL.md` 第 3 步里的这一句(以及同一步里"finished bullet"的判断标准):

   ```
   Set `resumeBullet` to the bullet's text copied character for character: remove only the leading list marker and the whitespace around the text, and join an item that was hard-wrapped across several lines back into one line with single spaces; change nothing else.
   ```
- **不要改** `skill.json` 里 `output` 的字段名:页面按这些名字把结果填进亮点卡片,改名后结果会被当作格式不正确而丢弃。


## 助手抽屉(`assistant`)

助手抽屉(点导航栏的"助手"按钮打开)每一轮都跑 `assistant` 这一个 skill(名字写在代码里),用「设置」页的强模型。它是**唯一**能改 skill 文件的地方:它有四个只属于它的工具(列出、读取、写入、删除 skill),生成、修改、经历提取的运行里没有这些工具,生成的 skill 也用不了。

- **写到哪**:从源码运行且没有设置数据目录时,直接改这个目录;安装版写到数据目录的 `skills/`,改内置 skill 时在那里放一份同名副本(取代内置的那份,内置文件不动),删掉副本就恢复内置版本。
- **写入前的检查**:skill 名只能用小写字母、数字、`-`、`_`(最长 64 个字符,不能叫 `generated`);`skill.json` 的 `name` 必须等于目录名;拼出的 skill 必须能被加载(格式、结果格式是 object、工具存在、`toolArgs` 合法、引用的 knowledge 存在),并且不能弄坏别的 skill。不通过就什么都不写。`SKILL.md` 最多 14000 字符,`skill.json` 最多 4000 字符。
- **删除**:只删数据目录(开发时即这个目录)里的;还被别的 skill 用到的(被 `references` 引用、是 plan 的 `outputSkill`、plan 需要的 planning)不能删,要先删用到它的;`resume-generation`、`refine-resume`、`extract-highlights`、`assistant` 没有别的副本时不能删。
- **它写的 skill 要守的规矩**写在 `assistant/SKILL.md` 里:skill 文件用英文;step skill 的正文是固定的祈使句;亮点取哪些列用 `toolArgs` 固定;页数要求只放在 `resume-one-page-fitting`。
- **换模型档位、步数**:改 `assistant/skill.json` 的 `modelTier`(默认 `strong`)和 `maxSteps`(默认 10)。`tools` 只能是这四个 skill 工具。

## 怎么改流程

编辑 `resume-generation/SKILL.md` 里的自然语言步骤(增删步骤、改变顺序或说明)。下次生成时会自动重新规划;没有现成 skill 能完成的新步骤,由模型生成新的 step skill 放到 `generated/` 下。

注意:流程里必须保留一个由 `generate-resume` 完成的步骤,它的结果就是最终的简历。
