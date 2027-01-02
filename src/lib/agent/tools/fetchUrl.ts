import { isIP } from "node:net";
import { z } from "zod";
import { type ToolContext, type Tool } from "@/lib/framework";
import { TAG_NETWORK } from "./policy";

export const FETCH_MAX_CHARS = 20000;
export const FETCH_TIMEOUT_MS = 15000;
export const FETCH_MAX_REDIRECTS = 5;
export const FETCH_MAX_BYTES = 2_000_000;

export type FetchUrlDeps = {
  fetch: typeof fetch;
  lookup: (hostname: string) => Promise<string[]>; // every address the name resolves to
  timeoutMs?: number;
};

export type FetchUrlResult = { url: string; text: string; truncated: boolean } | { error: string; status?: number };

const NO_TEXT_ERROR = "The page has no readable body text (it may require a login, or its content is rendered by scripts). Paste the JD text directly instead.";
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const TEXT_TYPES = new Set([...HTML_TYPES, "text/plain"]);

/** A refusal whose message is safe to hand to the model as-is. */
class Refusal extends Error {}

// ---------- address checks ----------

function ipv4Bytes(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const bytes = parts.map(Number);
  return bytes.every((b) => b <= 255) ? bytes : null;
}

function isBlockedIpv4([a, b, c]: number[]): boolean {
  return (
    a === 0 || // "this network", incl. 0.0.0.0
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expands a valid IPv6 literal (already checked by isIP) into its eight 16-bit groups. */
function ipv6Groups(ip: string): number[] {
  let s = ip.split("%")[0];
  if (s.includes(".")) {
    const lastColon = s.lastIndexOf(":");
    const v4 = ipv4Bytes(s.slice(lastColon + 1)) ?? [0, 0, 0, 0];
    s = `${s.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const parse = (part: string | undefined) => (part ? part.split(":").map((g) => parseInt(g, 16)) : []);
  const headGroups = parse(head);
  if (tail === undefined) return headGroups;
  const tailGroups = parse(tail);
  return [...headGroups, ...new Array<number>(8 - headGroups.length - tailGroups.length).fill(0), ...tailGroups];
}

function embeddedIpv4(hi: number, lo: number): number[] {
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function isBlockedIpv6(g: number[]): boolean {
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::, ::1 and IPv4-compatible ::/96
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedIpv4(embeddedIpv4(g[6], g[7])); // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isBlockedIpv4(embeddedIpv4(g[6], g[7])); // NAT64
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true; // IPv4-translated ::ffff:0:0/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local-use NAT64 64:ff9b:1::/48
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true; // Teredo 2001::/32, documentation 2001:db8::/32
  if (g[0] === 0x2002) return isBlockedIpv4(embeddedIpv4(g[1], g[2])); // 6to4
  return (
    (g[0] & 0xfe00) === 0xfc00 || // unique-local fc00::/7
    (g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (g[0] & 0xffc0) === 0xfec0 || // site-local fec0::/10 (deprecated)
    (g[0] & 0xff00) === 0xff00 // multicast
  );
}

/** Loopback, private, link-local, CGNAT, unspecified and multicast addresses, IPv4 and IPv6 (incl. ::ffff: mapped). */
export function isBlockedAddress(ip: string): boolean {
  const address = ip.replace(/^\[(.*)\]$/, "$1");
  switch (isIP(address)) {
    case 4:
      return isBlockedIpv4(ipv4Bytes(address) ?? [0]);
    case 6:
      return isBlockedIpv6(ipv6Groups(address));
    default:
      return true; // not an address at all: fail closed
  }
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Refuses anything that is not a public http(s) address. Every resolved address must be public.
 * Known limit: the name is resolved again when fetch connects (DNS rebinding window); closing it
 * would need pinning the IP, which the platform fetch cannot do without a new dependency.
 */
async function assertPublicUrl(url: URL, lookup: FetchUrlDeps["lookup"], signal: AbortSignal): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Refusal(`Only http and https links are supported; access refused: ${url.protocol}`);
  }
  let host = url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  let end = host.length;
  while (end > 0 && host[end - 1] === ".") end--; // every trailing dot: "foo.localhost.." is still localhost
  host = host.slice(0, end);
  const refused = new Refusal(`Access to a local or private-network address is refused: ${url.hostname}`);
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw refused;
    return;
  }
  if (host === "localhost" || host.endsWith(".localhost")) throw refused;
  const addresses = await withAbort(lookup(host), signal);
  if (addresses.length === 0) throw new Refusal(`Could not resolve the domain name: ${url.hostname}`);
  if (addresses.some(isBlockedAddress)) throw refused;
}

// ---------- body ----------

async function readCapped(response: Response, signal: AbortSignal): Promise<{ bytes: Uint8Array; capped: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(), capped: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  let capped = false;
  for (;;) {
    const { done, value } = await withAbort(reader.read(), signal);
    if (done) break;
    if (total + value.length > FETCH_MAX_BYTES) {
      chunks.push(value.subarray(0, FETCH_MAX_BYTES - total));
      total = FETCH_MAX_BYTES;
      capped = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, capped };
}

function decode(bytes: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes); // unknown charset label
  }
}

// ---------- text extraction ----------

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    const named = NAMED_ENTITIES[name.toLowerCase()];
    if (named !== undefined) return named;
    if (!name.startsWith("#")) return whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    if (code === 0xa0) return " ";
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function cleanLines(text: string): string {
  return text
    .replace(/ /g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v\r]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

// Every tag pattern uses [^<>]* so a "<" without a closing ">" cannot make it scan to the end of the input:
// on a 2 MB hostile page, [^>]* was quadratic and blocked the event loop (the timeout cannot interrupt sync work).
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<\/?(?:p|div|br|li|h[1-6]|tr)\b[^<>]*>/gi, "\n")
    .replace(/<[^<>]*>/g, "");
  return cleanLines(decodeEntities(text));
}

// ---------- tool ----------

function mediaType(response: Response): { type: string; charset?: string } {
  const header = response.headers.get("content-type") ?? "";
  const [type, ...params] = header.split(";").map((p) => p.trim());
  const charset = params.find((p) => p.toLowerCase().startsWith("charset="))?.slice(8).replace(/"/g, "");
  return { type: type.toLowerCase(), charset };
}

async function fetchPage(rawUrl: string, deps: FetchUrlDeps): Promise<FetchUrlResult> {
  const signal = AbortSignal.timeout(deps.timeoutMs ?? FETCH_TIMEOUT_MS); // caps the whole fetch, all hops included
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { error: `Not a valid link: ${rawUrl}` };
  }

  for (let hop = 0; ; hop++) {
    await assertPublicUrl(url, deps.lookup, signal);
    const response = await deps.fetch(url, { redirect: "manual", signal });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) return { error: `The page returned redirect HTTP ${response.status} but gave no target address.` };
      if (hop >= FETCH_MAX_REDIRECTS) return { error: `Stopped after more than ${FETCH_MAX_REDIRECTS} redirects.` };
      url = new URL(location, url);
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, error: `The page returned HTTP ${response.status} and cannot be read.` };
    }

    const { type, charset } = mediaType(response);
    if (!TEXT_TYPES.has(type)) {
      await response.body?.cancel().catch(() => undefined);
      return { error: `Unsupported content type: ${type || "unknown"}. Only web pages and plain text can be read; paste the JD text directly instead.` };
    }

    const { bytes, capped } = await readCapped(response, signal);
    const raw = decode(bytes, charset);
    const text = HTML_TYPES.has(type) ? htmlToText(raw) : cleanLines(raw);
    if (text.length === 0) return { error: NO_TEXT_ERROR };
    return {
      url: url.href,
      text: text.slice(0, FETCH_MAX_CHARS),
      truncated: capped || text.length > FETCH_MAX_CHARS,
    };
  }
}

export async function fetchJobDescription(url: string, deps: FetchUrlDeps): Promise<FetchUrlResult> {
  try {
    return await fetchPage(url, deps);
  } catch (err) {
    if (err instanceof Refusal) return { error: err.message };
    if (err instanceof Error && err.name === "TimeoutError") {
      return { error: `Reading the page timed out (after more than ${deps.timeoutMs ?? FETCH_TIMEOUT_MS} ms).` };
    }
    return { error: `Reading the page failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export function createFetchUrlTool(deps: FetchUrlDeps) {
  return {
    name: "fetch_url",
    description:
      "Fetch the job description page at a URL the user gave and return its readable text " +
      `(HTML stripped, at most ${FETCH_MAX_CHARS} characters). Only public http/https addresses are allowed.`,
    inputSchema: z.object({ url: z.string().min(1) }),
    access: "read",
    tags: [TAG_NETWORK],
    execute: ({ url }: { url: string }, _ctx: ToolContext) => fetchJobDescription(url, deps),
  } satisfies Tool<{ url: string }>;
}
