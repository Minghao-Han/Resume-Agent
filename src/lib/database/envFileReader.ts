import { parseEnv } from "@/lib/settings/envFile";

export interface SyncEnvFs {
  /** Throws an ENOENT error when the file is missing. */
  statSync(path: string): { ino: number | bigint; mtimeMs: number; size: number };
  readFileSync(path: string, encoding: "utf8"): string;
}

function isMissing(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * A synchronous reader of the data-dir `.env` that parses the file again only when it changed
 * (inode, size or modification time: the settings page replaces it by an atomic rename). null when the file is missing.
 */
export function cachedEnvFileReader(path: string, fs: SyncEnvFs): () => Record<string, string> | null {
  let signature: string | null = null;
  let values: Record<string, string> | null = null;
  return () => {
    let next: string;
    try {
      const stat = fs.statSync(path);
      next = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    } catch (err) {
      if (!isMissing(err)) throw err;
      signature = null;
      values = null;
      return null;
    }
    if (next !== signature) {
      values = parseEnv(fs.readFileSync(path, "utf8"));
      signature = next;
    }
    return values;
  };
}
