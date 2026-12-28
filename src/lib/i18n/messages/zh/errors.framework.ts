/**
 * Errors reported by the agent framework (src/lib/framework).
 * A message that ends with `{detail}` wraps another failure: `detail` is its technical text, or empty
 * when the failure is itself a coded error, which then follows as a cause.
 */
export const frameworkErrors = {
  // A run as a whole.
  RUN_CRASHED: "运行出错：{detail}",
  SKILL_LOAD_FAILED: "加载 skill 失败：{detail}",
  /** Its causes are the problems found in the skill files. */
  SKILL_CONFIG_PROBLEMS: "skill 配置有问题：",
  PLAN_SKILL_NOT_FOUND: "plan skill「{plan}」不存在",
  STEP_SKILL_NOT_FOUND: "skill「{skill}」不存在",
  NO_TASK_FOR_OUTPUT_SKILL: "没有任务绑定到 outputSkill「{skill}」",
  TASK_HAS_NO_RESULT: "任务 {index} 没有结果",

  // Planning and skill resolution, before any task runs.
  /** Its causes are the problems of the last plan the model submitted. */
  PLANNING_FAILED: "规划失败：{detail}",
  PLANNING_TIMED_OUT: "规划超时。",
  PLANNING_SKILL_MISSING: "缺少 planning skill",
  /** Its causes are the problems of the last resolution the model submitted. */
  RESOLUTION_FAILED: "解析 skill 失败：{detail}",
  RESOLUTION_TIMED_OUT: "解析 skill 超时。",
  PLAN_CACHE_READ_FAILED: "读取 plan 缓存失败：{detail}",
  PLAN_CACHE_WRITE_FAILED: "写入 plan 缓存失败：{detail}",
  PLAN_NAME_INVALID: "plan 名称不合法：{plan}",

  // One task.
  TASK_FAILED: "任务未成功。",
  TASK_TIMED_OUT: "任务超时。",
  TASK_STEPS_EXHAUSTED: "步数用尽且未提交合格的结果。",
  TASK_CRASHED: "任务执行出错：{detail}",
  TASK_SKIPPED: "因任务 {index} 失败而跳过。",
  TASK_SKILL_NOT_FOUND: "任务 {index} 绑定的 skill「{skill}」不存在",
  MODEL_CALL_FAILED: "模型调用失败：{detail}",
  MODEL_REPLY_UNRECOGNIZED: "模型返回的内容无法识别。",

  // Tools.
  TOOL_NAME_DUPLICATED: "工具名称重复：{tool}",
  TOOL_ARGUMENTS_NOT_JSON: "工具参数不是合法的 JSON：{detail}",

  // Skill files.
  SKILL_CONFIG_UNPARSABLE: "无法解析 {path}：{detail}",
  SKILL_CONFIG_INVALID: "{path} 格式不正确：{detail}",
  SKILL_PROMPT_UNREADABLE: "无法读取 {path}：{detail}",
  SKILL_UNKNOWN_TOOL: "skill「{skill}」引用了不存在的工具「{tool}」",
  SKILL_UNKNOWN_KNOWLEDGE: "skill「{skill}」引用了不存在的知识 skill「{knowledge}」",
  SKILL_OUTPUT_NOT_OBJECT: "skill「{skill}」的结果格式有问题：必须是 type 为 object 的 JSON Schema",
  SKILL_OUTPUT_INVALID: "skill「{skill}」的结果格式有问题：{detail}",
  PLAN_OUTPUT_SKILL_MISSING: "plan skill「{plan}」的 outputSkill「{skill}」不存在",
  SKILL_PINS_ARGS_OF_UNLISTED_TOOL: "skill「{skill}」为不在其 tools 里的工具「{tool}」固定了参数",
  SKILL_PINS_UNKNOWN_ARG: "skill「{skill}」为工具「{tool}」固定了它没有的参数「{arg}」",
  SKILL_PINS_INVALID_ARG: "skill「{skill}」为工具「{tool}」固定的参数「{arg}」不符合该工具的参数格式",
  GENERATED_SKILL_PINS_ARGS: "生成的 skill「{skill}」不能固定工具参数",

  // Problems of a plan the model submitted. The model reads the English text of these.
  SUBMISSION_TOOL_NOT_CALLED: "没有调用 {tool} 提交结果",
  PLAN_FORMAT_INVALID: "参数不符合 plan 的格式：{path} {detail}",
  PLAN_TASK_COUNT_OUT_OF_RANGE: "任务数量必须在 1 到 {max} 之间，现在是 {count}",
  PLAN_TASK_INDEX_DUPLICATED: "任务序号 {index} 重复了",
  PLAN_TASK_INDEX_MISSING: "任务序号必须正好是 1 到 {total}，缺少 {index}",
  PLAN_TASK_INDEX_OUT_OF_RANGE: "任务序号 {index} 不在 1 到 {total} 的范围内",
  PLAN_TASK_DEPENDS_ON_ITSELF: "任务 {index} 不能依赖自己",
  PLAN_TASK_DEPENDS_ON_MISSING_TASK: "任务 {index} 依赖的任务 {dependency} 不存在",
  PLAN_TASK_DEPENDENCY_REPEATED: "任务 {index} 重复依赖了任务 {dependency}",
  PLAN_DEPENDENCY_CYCLE: "任务依赖里有环，涉及任务 {tasks}",

  // Problems of a skill resolution the model submitted. The model reads the English text of these.
  RESOLUTION_FORMAT_INVALID: "参数格式不正确：{path} {detail}",
  RESOLUTION_TASK_BOUND_TWICE: "任务 {index} 被绑定了不止一次",
  RESOLUTION_TASK_UNBOUND: "任务 {index} 没有绑定 skill",
  RESOLUTION_BINDING_UNKNOWN_TASK: "有一条绑定指向不存在的任务 {index}",
  RESOLUTION_BINDING_UNKNOWN_SKILL: "任务 {index} 绑定的 skill「{skill}」不存在",
  RESOLUTION_OUTPUT_SKILL_COUNT: "必须正好有一个任务绑定到「{skill}」，现在有 {count} 个",
  GENERATED_SKILL_NAME_INVALID: "生成的 skill「{skill}」名称不合法：只能使用小写字母、数字、下划线和连字符，最多 64 个字符",
  GENERATED_SKILL_NAME_TAKEN: "生成的 skill「{skill}」与已有的 skill 重名",
  GENERATED_SKILL_DUPLICATED: "生成的 skill「{skill}」被生成了不止一次",
  GENERATED_SKILL_NOT_STEP: "生成的 skill「{skill}」必须是生成的 step skill",
  GENERATED_SKILL_UNKNOWN_TOOL: "生成的 skill「{skill}」引用了不存在的工具「{tool}」",
  GENERATED_SKILL_WRITE_TOOL: "生成的 skill「{skill}」不能使用非只读工具「{tool}」",
  GENERATED_SKILL_ISOLATED_TOOLS_TOGETHER: "生成的 skill「{skill}」不能同时使用「{sink}」工具（{sinkTools}）和「{source}」工具（{sourceTools}）",
  GENERATED_SKILL_MAX_STEPS_OUT_OF_RANGE: "生成的 skill「{skill}」的 maxSteps 必须在 1 到 {max} 之间，现在是 {maxSteps}",
  GENERATED_SKILL_UNKNOWN_KNOWLEDGE: "生成的 skill「{skill}」引用了不存在的知识 skill「{knowledge}」",
  GENERATED_SKILL_OUTPUT_NOT_OBJECT: "生成的 skill「{skill}」的结果格式有问题：必须是 type 为 object 的 JSON Schema",
  GENERATED_SKILL_OUTPUT_INVALID: "生成的 skill「{skill}」的结果格式有问题：{detail}",
  GENERATED_SKILL_UNUSED: "生成的 skill「{skill}」没有被任何任务使用",
  GENERATED_SKILL_TAINTED_DEPENDENCY: "任务 {index} 使用生成的 skill「{skill}」（带有「{sink}」工具），不能依赖使用「{source}」工具的任务 {upstream}",
};
