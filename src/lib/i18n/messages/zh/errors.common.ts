/** Errors any part of the app can report. */
export const commonErrors = {
  INTERNAL_ERROR: "服务器出错了：{detail}",
  INVALID_REQUEST: "请求内容不合法。",
  JSON_REQUIRED: "请求内容必须是 JSON。",
  NOT_FOUND: "找不到这条内容，它可能已经被删除。",
  /** Raised in the browser: the request never got an answer. */
  NETWORK_ERROR: "连不上服务器，请确认应用正在运行后重试。",
  /** Raised in the browser: the answer was not JSON. */
  INVALID_SERVER_RESPONSE: "服务器返回了无效响应（状态码 {status}）。",
  /** Raised in the browser: an error answer without an error code. */
  REQUEST_FAILED: "请求失败（状态码 {status}）。",
};
