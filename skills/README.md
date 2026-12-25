# 内置 skill 说明(只给人看)

这个文件不是 skill:加载器只把含 `skill.json` 的子目录当作 skill,根目录下的普通文件会被忽略,所以这里的内容不会进入任何模型的提示词。

## 目录是什么

每个子目录是一个 skill,由 `skill.json`(配置)和 `SKILL.md`(正文,会原样成为模型的 system prompt)组成。按 `skill.json` 里的 `kind` 分四类:

| 类型 | 目录 | 作用 |
|---|---|---|
| planning | `planning` | 告诉模型怎样把一段自然语言流程拆成任务(plan)。 |
| plan | `resume-generation` | 用自然语言写的"按 JD 生成简历"流程。`outputSkill` 指定由哪个 step skill 给出最终结果(`generate-resume`)。 |
| step | `read-jd`、`analyze-jd`、`survey-experiences`、`select-highlights`、`generate-resume`、`review-resume`、`refine-resume` | 具体执行一个任务:可用的工具、模型档位、最多步数、结果格式,以及固定的工具参数(`toolArgs`)。`refine-resume` 用于在生成后按用户的要求修改简历。 |
| knowledge | `resume-jd-reading`、`resume-bullet-writing`、`resume-typst-writing`、`resume-one-page-fitting` | 写作知识。step skill 在 `references` 里列出它们,正文会附在该 step skill 的 system prompt 后面。 |

**怎样改**:安装版不要直接改这里的文件(升级时会被覆盖)。把要改的 skill 目录整个复制到数据目录(`RESUME_AGENT_DATA_DIR`)的 `skills/` 下再改;数据目录里的 skill 与内置 skill 同名时,数据目录里的那份生效。从源码运行且没有设置数据目录时,数据目录就是仓库根目录,直接改这里即可。

模型在规划时为流程里没有现成 skill 的步骤生成的新 skill 放在数据目录的 `skills/generated/` 下,不会覆盖人写的 skill。

改完不用重启,下次运行时生效。

## bullet 怎么产生,怎么换成从 STAR-Q 重写

默认做法是**沿用已保存的 bullet**:`generate-resume` 和 `refine-resume` 只取回每个亮点的标题、已保存的 bullet(`resumeBullet`)、标签和技术栈,并按原文使用 bullet,只做贴近 JD 的轻微措辞调整。

要改成**根据 STAR-Q 内容重新撰写 bullet**,在 `generate-resume` 和 `refine-resume` 两个 skill 里各做两处修改:

1. `skill.json`:把 `toolArgs.get_highlights.fields` 改为

   ```json
   ["title", "situation", "task", "action", "result", "quantify", "tags", "skills"]
   ```

2. `SKILL.md`:把正文里这一句

   ```
   每条 bullet 直接使用 get_highlights 返回的该亮点的 resumeBullet 原文,只允许为贴近 JD 的用词做轻微的措辞调整,不得加入 resumeBullet 里没有的内容。
   ```

   换成

   ```
   每条 bullet 根据 get_highlights 返回的该亮点的 situation、task、action、result、quantify 重新撰写,突出与 JD 相关的结果和数字,不得加入这些字段里没有的内容。
   ```

两处要一起改:只改其中一处,模型会拿不到需要的内容,或拿到了却被要求不用。

## 怎么关闭"压到一页"

篇幅要求只写在 knowledge `resume-one-page-fitting` 里。两种做法任选其一:

- 从 `generate-resume` 和 `refine-resume` 的 `skill.json` 的 `references` 里去掉 `"resume-one-page-fitting"`。去掉后能编译通过即算完成,不再检查页数和填充率。
- 或者改写 `resume-one-page-fitting/SKILL.md` 开头的页数与填充率要求(目标是 `compile_document` 返回的 `pageCount` 为 1 且 `fillRatio` 不低于 0.9),例如改成两页。

## 怎么改流程

编辑 `resume-generation/SKILL.md` 里的自然语言步骤(增删步骤、改变顺序或说明)。下次生成时会自动重新规划;没有现成 skill 能完成的新步骤,由模型生成新的 step skill 放到 `generated/` 下。

注意:流程里必须保留一个由 `generate-resume` 完成的步骤,它的结果就是最终的简历。
