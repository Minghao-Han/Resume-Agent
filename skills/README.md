# 内置 skill 说明(只给人看)

这个文件不是 skill:加载器只把含 `skill.json` 的子目录当作 skill,根目录下的普通文件会被忽略,所以这里的内容不会进入任何模型的提示词。

## 目录是什么

每个子目录是一个 skill,由 `skill.json`(配置)和 `SKILL.md`(正文,会原样成为模型的 system prompt)组成。按 `skill.json` 里的 `kind` 分四类:

| 类型 | 目录 | 作用 |
|---|---|---|
| planning | `planning` | 告诉模型怎样把一段自然语言流程拆成任务(plan)。 |
| plan | `resume-generation` | 用自然语言写的"按 JD 生成简历"流程。`outputSkill` 指定由哪个 step skill 给出最终结果(`generate-resume`)。 |
| step | `analyze-jd`、`select-highlights`、`generate-resume`、`review-resume`、`refine-resume`、`extract-highlights`、`assistant` | 具体执行一个任务:可用的工具、模型档位、最多步数、结果格式,以及固定的工具参数(`toolArgs`)。`refine-resume` 用于在生成后按用户的要求修改简历;`extract-highlights` 是经历页(`/experience`)每一轮提取或对话所跑的 skill;`assistant` 是助手抽屉(点导航栏的"助手"按钮打开)每一轮所跑的 skill。 |
| knowledge | `resume-jd-reading`、`resume-bullet-writing`、`resume-typst-writing`、`resume-one-page-fitting`、`star-q-extraction`、`resume-highlight-extraction` | 写作知识。step skill 在 `references` 里列出它们,正文会附在该 step skill 的 system prompt 后面。后两份(STAR-Q 拆分、找亮点与核实)只给 `extract-highlights` 用。 |

**怎样改**:最简单的是点导航栏的"助手"按钮,在助手抽屉里用对话让它改(见下文「助手抽屉」);也可以手动改文件。安装版不要直接改这里的文件(升级时会被覆盖)。把要改的 skill 目录整个复制到数据目录(`RESUME_AGENT_DATA_DIR`)的 `skills/` 下再改;数据目录里的 skill 与内置 skill 同名时,数据目录里的那份生效。从源码运行且没有设置数据目录时,数据目录就是仓库根目录,直接改这里即可。

模型在规划时为流程里没有现成 skill 的步骤生成的新 skill 放在数据目录的 `skills/generated/` 下,不会覆盖人写的 skill。

改完不用重启,下次运行时生效。

## 生成流程的四步

`resume-generation` 的流程是:分析 JD(`analyze-jd`,JD 是链接时先抓取网页)→ 选定亮点(`select-highlights`)→ 生成简历(`generate-resume`)→ 检查(`review-resume`)。

- **分析 JD**自己取 JD:输入是链接时调一次 `fetch_url`,是文本时不调工具。它先判断拿到的是不是一份真正的职位描述(不是登录或验证码页、"职位已关闭"页、职位列表、只有导航或 cookie 说明的页面);不是、抓取出错或 JD 为空时,它提交一个通不过结果格式的结果(`role` 为空),任务失败,后面的步骤都被跳过,页面显示一句固定的提示(链接:"无法读取该链接的内容,请改为直接粘贴 JD 文本。";空文本:"没有提供 JD 正文,请粘贴 JD 文本或链接。";其他文本:"无法从这段文字里识别出职位描述,请确认粘贴的是完整的 JD。")。模型调用本身出错时显示的是那条错误。以前单独有一步 `read-jd` 让模型把抓到的网页原样抄一遍再交给分析,实测一次就花了 7115 个输出 token、21 秒,已删除。

- **选定亮点**自己调一次 `list_experiences`,拿到全部经历和亮点简介后按 JD 挑选。以前单独有一步 `survey-experiences` 把经历库原样抄一遍再交给下一步,白白花 token,已删除。
- **生成简历**不再拿到整份经历库概要。只有编译后按篇幅要求页面填不满时,它才调用 `list_supplementary_highlights`(传入已经用在简历上的亮点 id,返回其余亮点的简介),再用 `get_highlights` 取回要补的亮点;其他情况不调用。`refine-resume` 也有这个工具,规则相同。
- 以前生成后还有一项"关键词覆盖检查"(对照 JD 和亮点标签找简历没覆盖的关键词),已按 owner 的决定删除。
- **检查**只看生成的 Typst 源码是否符合模板:导入和开头的设置是否保留、条目是否用模板自己的函数写、有没有模板里没有的样式、有没有残留模板里的示例内容、各节顺序是否与模板一致。它只取模板(`get_template`),不再取亮点和个人信息,也不核对事实。发现的问题附在对话里的说明后面。
- `compile_document` 只在自动修正(比如把 `**粗体**` 改成 Typst 写法、给 `$` 加转义)真的改动了源码时才返回修正后的源码 `sanitizedSource`,否则不回传整份源码。

## bullet 怎么产生,怎么换成从 STAR-Q 重写

默认做法是**沿用已保存的 bullet**:`generate-resume` 和 `refine-resume` 只取回每个亮点的标题、已保存的 bullet(`resumeBullet`)、标签和技术栈,并按原文使用 bullet,只做贴近 JD 的轻微措辞调整。

要改成**根据 STAR-Q 内容重新撰写 bullet**,在 `generate-resume` 和 `refine-resume` 两个 skill 里各做两处修改:

1. `skill.json`:把 `toolArgs.get_highlights.fields` 改为

   ```json
   ["title", "situation", "task", "action", "result", "quantify", "tags", "skills"]
   ```

2. `SKILL.md`:把正文里这一句(两个 skill 里一字不差)

   ```
   For each bullet, use the highlight's resumeBullet exactly as get_highlights returns it: the only change allowed is light rewording toward the JD's terms, and never add content that is not in resumeBullet.
   ```

   换成

   ```
   For each bullet, rewrite the highlight from the situation, task, action, result and quantify that get_highlights returns for it, bringing out the results and numbers relevant to the JD, and never add content that is not in situation, task, action, result or quantify.
   ```

两处要一起改:只改其中一处,模型会拿不到需要的内容,或拿到了却被要求不用。

## 怎么关闭"压到一页"

篇幅要求只写在 knowledge `resume-one-page-fitting` 里。两种做法任选其一:

- 从 `generate-resume` 和 `refine-resume` 的 `skill.json` 的 `references` 里去掉 `"resume-one-page-fitting"`。去掉后能编译通过即算完成,不再检查页数和填充率。
- 或者改写 `resume-one-page-fitting/SKILL.md` 开头的页数与填充率要求(目标是 `compile_document` 返回的 `pageCount` 为 1 且 `fillRatio` 不低于 0.9),例如改成两页。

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
