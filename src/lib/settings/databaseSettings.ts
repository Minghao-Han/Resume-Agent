import { z } from "zod";
import { DEFAULT_LOCAL_URL, databaseSource, selectDatabase, type EnvSource } from "@/lib/database/core.mjs";
import { tursoUrlProblem } from "@/lib/database/url.mjs";
import { parseEnv, updateEnv } from "./envFile";
import type { EnvFileFs } from "./llmSettings";

export type DatabaseSettingsInput = { tursoUrl: string; authToken: string };

/** The message a refused URL gets; generic, so the 400 response never repeats what was sent. */
export const TURSO_URL_ERROR = "数据库地址只支持 libsql://、https:// 或 wss:// 开头,且不能带账号、查询参数或 #。";

// A quote or a control character (including a newline) would corrupt or inject lines into the env file.
const safeText = z.string().trim().refine((value) => !/['\p{Cc}]/u.test(value));

export const databaseSettingsInputSchema: z.ZodType<DatabaseSettingsInput> = z.object({
  tursoUrl: safeText.refine((value) => value === "" || tursoUrlProblem(value) === null),
  authToken: safeText.refine((value) => !/\s/.test(value)),
}).strict();

export type DatabaseSettingsView = {
  tursoUrl: string;
  authTokenSet: boolean;
  authTokenLast4: string;
  /** Which database the app uses right now, from the saved configuration. */
  active: "local" | "turso" | "invalid";
  localUrl: string;
  /** Why the saved Turso URL cannot be used; empty unless `active` is "invalid". */
  configError: string;
};

const MIN_TOKEN_LENGTH_FOR_HINT = 12;

export class DatabaseSettingsStore {
  constructor(
    private readonly envPath: string,
    private readonly fs: EnvFileFs,
    private readonly processEnv: EnvSource,
  ) {}

  /** The configuration db.ts uses: the process environment with the file's Turso keys on top. */
  async source(): Promise<EnvSource> {
    const content = await this.fs.read(this.envPath);
    return databaseSource(this.processEnv, content === null ? null : parseEnv(content));
  }

  async view(): Promise<DatabaseSettingsView> {
    const source = await this.source();
    const token = (source.TURSO_AUTH_TOKEN ?? "").trim();
    const selection = selectDatabase(source);
    return {
      tursoUrl: (source.TURSO_DATABASE_URL ?? "").trim(),
      authTokenSet: token !== "",
      authTokenLast4: token.length >= MIN_TOKEN_LENGTH_FOR_HINT ? token.slice(-4) : "",
      active: selection.kind,
      localUrl: source.DATABASE_URL ?? DEFAULT_LOCAL_URL,
      configError: selection.kind === "invalid" ? selection.error : "",
    };
  }

  /**
   * Writes the Turso keys, keeping every other line of the file. An empty token keeps the saved one;
   * an empty URL switches back to the local file and clears the token (a new URL needs one typed anyway).
   */
  async save(input: DatabaseSettingsInput): Promise<DatabaseSettingsView> {
    const updates: Record<string, string> = { TURSO_DATABASE_URL: input.tursoUrl };
    if (input.tursoUrl === "") updates.TURSO_AUTH_TOKEN = "";
    else if (input.authToken !== "") updates.TURSO_AUTH_TOKEN = input.authToken;
    const content = (await this.fs.read(this.envPath)) ?? "";
    await this.fs.write(this.envPath, updateEnv(content, updates));
    return this.view();
  }
}
