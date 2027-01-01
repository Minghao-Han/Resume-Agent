/** Errors of the agent runs (resume generation, highlight distilling, the assistant) and of their stream client. */
export const agentErrors = {
  // Refused before the run starts (HTTP error responses).
  /** The response also carries `missing`: the names of the missing settings. */
  LLM_CONFIG_INCOMPLETE: "模型配置不完整，请先到设置页面填写。",
  JD_EMPTY: "JD 内容为空，请粘贴 JD 文本或链接。",
  GENERATE_TEMPLATE_NOT_FOUND: "模板不存在。",
  RAW_INPUT_EMPTY: "经历原文为空，请先粘贴经历描述。",

  // The `error` of a failed run result.
  /** The run failed and reported no reason. */
  RUN_FAILED: "运行失败。",
  JD_FETCH_RATE_LIMITED: "职位网站暂时限制了读取请求（HTTP 429）。请稍后重试，或直接粘贴职位描述。",
  JD_FETCH_FAILED: "读取职位链接失败。{detail}",
  JD_URL_UNREADABLE: "无法读取该链接的内容，请改为直接粘贴 JD 文本。",
  JD_TEXT_MISSING: "没有提供 JD 正文，请粘贴 JD 文本或链接。",
  JD_NOT_RECOGNIZED: "无法从这段文字里识别出职位描述，请确认粘贴的是完整的 JD。",
  RESUME_OUTPUT_INVALID: "生成结果的格式不正确，无法取出简历源码。",
  DISTILL_OUTPUT_INVALID: "提取结果的格式不正确，没有更新亮点。",
  ASSISTANT_OUTPUT_INVALID: "助手的回复格式不正确。",

  // Raised in the browser by the stream client and the pages' run helpers.
  /** The stream ended before the final result arrived. */
  STREAM_CONNECTION_LOST: "连接中断，没有收到最终结果。请重试。",
  /** The run finished without a result of the expected shape. */
  DISTILL_RESULT_MISSING: "没有收到有效的提炼结果。",
  ASSISTANT_RESULT_MISSING: "没有收到有效的回复。",
  UNEXPECTED_ERROR: "出错了，请重试。",
};
