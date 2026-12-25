import { parse } from "dotenv";

export function parseEnv(content: string): Record<string, string> {
  return parse(content);
}

function formatLine(key: string, value: string): string {
  if (/['\r\n]/.test(value)) throw new Error(`Value for ${key} contains a quote or a line break.`);
  // Single quotes are literal in dotenv, so the value needs no escaping (callers reject values containing one).
  return value === "" ? `${key}=` : `${key}='${value}'`;
}

function lineKey(line: string): string | null {
  return /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=/.exec(line)?.[1] ?? null;
}

/** Rewrites the lines of the given keys, appends keys that are absent, keeps every other line as is. */
export function updateEnv(content: string, updates: Record<string, string>): string {
  const pending = new Set(Object.keys(updates));
  const lines: string[] = [];
  for (const line of content === "" ? [] : content.replace(/\n$/, "").split("\n")) {
    const key = lineKey(line);
    if (key === null || !Object.hasOwn(updates, key)) {
      lines.push(line);
    } else if (pending.delete(key)) {
      lines.push(formatLine(key, updates[key]));
    }
    // Later duplicates of an updated key are dropped.
  }
  for (const key of pending) lines.push(formatLine(key, updates[key]));
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
