// Browser-safe and dependency-free: used by the settings page, the server and bin/resume-agent.js.

/** The URL schemes a Turso (libSQL) database is reachable at. */
export const TURSO_URL_SCHEMES = ["libsql:", "https:", "wss:"];

/**
 * Why a non-empty Turso URL cannot be used, or null when it can. The message never repeats the URL.
 * @param {string} value
 * @returns {string | null}
 */
export function tursoUrlProblem(value) {
  /** @type {URL} */
  let url;
  try {
    url = new URL(value);
  } catch {
    return "数据库地址格式不正确,应形如 libsql://<数据库名>.turso.io。";
  }
  if (!TURSO_URL_SCHEMES.includes(url.protocol)) return "数据库地址只支持 libsql://、https:// 或 wss:// 开头。";
  if (url.hostname === "") return "数据库地址缺少主机名。";
  // The token belongs in its own field: a URL is shown on the page and may appear in errors.
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return "数据库地址不能带账号、查询参数或 #;令牌请填在令牌框里。";
  }
  return null;
}
