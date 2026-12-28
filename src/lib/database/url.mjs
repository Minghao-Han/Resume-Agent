// Browser-safe and dependency-free: used by the settings page, the server and bin/resume-agent.js.

/** The URL schemes a Turso (libSQL) database is reachable at. */
export const TURSO_URL_SCHEMES = ["libsql:", "https:", "wss:"];

/**
 * Why a Turso URL cannot be used: each code with its English text, for the command line. The app shows
 * the code's message in the interface language instead (the same codes are error codes in
 * src/lib/i18n/messages). No text repeats the URL.
 */
export const TURSO_URL_PROBLEMS = {
  TURSO_URL_MALFORMED: "The database URL isn't valid. It should look like libsql://<database-name>.turso.io.",
  TURSO_URL_SCHEME: "The database URL must start with libsql://, https:// or wss://.",
  TURSO_URL_NO_HOST: "The database URL has no host name.",
  TURSO_URL_EXTRAS: "The database URL can't contain a user name, query parameters or #. Enter the token in the token field.",
};

/** @typedef {keyof typeof TURSO_URL_PROBLEMS} TursoUrlProblem */

/**
 * The code of why a non-empty Turso URL cannot be used, or null when it can.
 * @param {string} value
 * @returns {TursoUrlProblem | null}
 */
export function tursoUrlProblem(value) {
  /** @type {URL} */
  let url;
  try {
    url = new URL(value);
  } catch {
    return "TURSO_URL_MALFORMED";
  }
  if (!TURSO_URL_SCHEMES.includes(url.protocol)) return "TURSO_URL_SCHEME";
  if (url.hostname === "") return "TURSO_URL_NO_HOST";
  // The token belongs in its own field: a URL is shown on the page and may appear in errors.
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return "TURSO_URL_EXTRAS";
  return null;
}
