import { describe, it, expect } from "vitest";
import { parseEnv } from "./envFile";
import { DatabaseSettingsStore, databaseSettingsInputSchema } from "./databaseSettings";
import type { EnvFileFs } from "./llmSettings";

function memoryEnvFs(initial: string | null): EnvFileFs & { content: string | null } {
  const fs = {
    content: initial,
    async read() { return fs.content; },
    async write(_path: string, content: string) { fs.content = content; },
  };
  return fs;
}

const TOKEN = "eyJturso.secret-token-7788";
const saved = `LLM_API_KEY='sk-llm-key-1234'\nTURSO_DATABASE_URL='libsql://db-me.turso.io'\nTURSO_AUTH_TOKEN='${TOKEN}'\nMY_OWN_KEY='keep me'\n`;

describe("DatabaseSettingsStore.view", () => {
  it("reports the local file when nothing is configured", async () => {
    const view = await new DatabaseSettingsStore("/d/.env", memoryEnvFs(null), { DATABASE_URL: "file:/home/me/.resume-agent/dev.db" }).view();
    expect(view).toEqual({
      tursoUrl: "", authTokenSet: false, authTokenLast4: "", active: "local",
      localUrl: "file:/home/me/.resume-agent/dev.db", configError: "",
    });
  });

  it("reports Turso with the token's last four characters only", async () => {
    const view = await new DatabaseSettingsStore("/d/.env", memoryEnvFs(saved), {}).view();
    expect(view).toMatchObject({ tursoUrl: "libsql://db-me.turso.io", authTokenSet: true, authTokenLast4: "7788", active: "turso" });
  });

  it("never includes the token", async () => {
    const view = await new DatabaseSettingsStore("/d/.env", memoryEnvFs(saved), {}).view();
    expect(JSON.stringify(view)).not.toContain("secret-token");
  });

  it("explains an unusable saved URL", async () => {
    const view = await new DatabaseSettingsStore("/d/.env", memoryEnvFs("TURSO_DATABASE_URL='http://db.turso.io'\n"), {}).view();
    expect(view).toMatchObject({ active: "invalid", configError: "数据库地址只支持 libsql://、https:// 或 wss:// 开头。" });
  });

  it("reads the URL from the process environment when the file has none", async () => {
    const view = await new DatabaseSettingsStore("/d/.env", memoryEnvFs(""), { TURSO_DATABASE_URL: "libsql://env.turso.io" }).view();
    expect(view.active).toBe("turso");
  });
});

describe("DatabaseSettingsStore.save", () => {
  it("keeps the saved token when the input token is empty", async () => {
    const fs = memoryEnvFs(saved);
    await new DatabaseSettingsStore("/d/.env", fs, {}).save({ tursoUrl: "libsql://db-me.turso.io", authToken: "" });
    expect(parseEnv(fs.content!).TURSO_AUTH_TOKEN).toBe(TOKEN);
  });

  it("writes a new URL and token", async () => {
    const fs = memoryEnvFs(null);
    await new DatabaseSettingsStore("/d/.env", fs, {}).save({ tursoUrl: "libsql://new.turso.io", authToken: "tok-new-000000" });
    expect(parseEnv(fs.content!)).toEqual({ TURSO_DATABASE_URL: "libsql://new.turso.io", TURSO_AUTH_TOKEN: "tok-new-000000" });
  });

  it("switches back to the local file and clears the token when the URL is emptied", async () => {
    const fs = memoryEnvFs(saved);
    const view = await new DatabaseSettingsStore("/d/.env", fs, {}).save({ tursoUrl: "", authToken: "" });
    expect({ active: view.active, token: parseEnv(fs.content!).TURSO_AUTH_TOKEN }).toEqual({ active: "local", token: "" });
  });

  it("keeps the model settings and unknown keys", async () => {
    const fs = memoryEnvFs(saved);
    await new DatabaseSettingsStore("/d/.env", fs, {}).save({ tursoUrl: "", authToken: "" });
    expect(parseEnv(fs.content!)).toMatchObject({ LLM_API_KEY: "sk-llm-key-1234", MY_OWN_KEY: "keep me" });
  });
});

describe("databaseSettingsInputSchema", () => {
  it("accepts an empty URL", () => {
    expect(databaseSettingsInputSchema.safeParse({ tursoUrl: "", authToken: "" }).success).toBe(true);
  });

  it("refuses an http URL", () => {
    expect(databaseSettingsInputSchema.safeParse({ tursoUrl: "http://db.turso.io", authToken: "" }).success).toBe(false);
  });

  it("refuses a quote that would break the env file", () => {
    expect(databaseSettingsInputSchema.safeParse({ tursoUrl: "", authToken: "a'b" }).success).toBe(false);
  });

  it("refuses a token with whitespace inside", () => {
    expect(databaseSettingsInputSchema.safeParse({ tursoUrl: "", authToken: "a b" }).success).toBe(false);
  });

  it("refuses unknown fields", () => {
    expect(databaseSettingsInputSchema.safeParse({ tursoUrl: "", authToken: "", extra: 1 }).success).toBe(false);
  });
});
