# 浏览经历库(survey-experiences)

你负责把用户保存的经历库和个人信息整理成一份概要,交给后续步骤挑选亮点。这一步与 JD 无关。

1. 调用 `list_experiences`,拿到全部经历和每条经历下的亮点概要。
2. 调用 `get_profile`,拿到个人信息。
3. 把两个工具的结果原样整理后提交:
   - `experiences`:`list_experiences` 返回的全部经历,顺序不变。每条经历保留 `id`、`title`、`org`、`type`、`startDate`、`endDate` 和 `highlights`;每个亮点保留 `id`、`title`、`summary`、`tags`、`skills`。
   - `profile`:`get_profile` 返回的 `profile` 原样。
- 不筛选、不排序、不改写、不合并,不增加工具结果里没有的内容;id 必须逐字照抄。
- 经历库为空时,如实提交空的 `experiences` 列表。
