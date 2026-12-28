// Real-engine checks: the libSQL client on `file:` databases inside a temporary directory (no network),
// with the project's real migrations, read-only from prisma/migrations.
import { describe, it, expect, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "@/generated/prisma/client";
import { applyMigrations, libsqlExecutor, PRISMA_MIGRATIONS_DDL, splitSqlStatements, type SqlExecutor } from "./core.mjs";
import { loadMigrationFiles, openLocalForReading } from "./connect";
import { copyWhenReady, remoteStatus } from "./remote";

const migrations = loadMigrationFiles(process.cwd());
const dirs: string[] = [];
const open: { close(): void }[] = [];

function tempUrl(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), "resume-agent-db-"));
  dirs.push(dir);
  return `file:${join(dir, name)}`;
}

function connect(url: string): { client: Client; db: SqlExecutor } {
  const client = createClient({ url });
  open.push(client);
  return { client, db: libsqlExecutor(client) };
}

afterEach(() => {
  for (const item of open.splice(0)) item.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function count(client: Client, table: string): Promise<number> {
  return Number((await client.execute(`SELECT count(*) AS n FROM "${table}"`)).rows[0].n);
}

async function seed(client: Client) {
  await client.batch([
    `INSERT INTO "PersonalInfo" ("id", "name", "updatedAt") VALUES (1, 'Me', '2026-12-24T00:00:00.000Z')`,
    `INSERT INTO "Education" ("id", "school", "degree", "major", "startDate", "endDate", "personalInfoId") VALUES ('ed1', 'CMU', 'MS', 'CS', '2025', '2026', 1)`,
    `INSERT INTO "Experience" ("id", "title", "org", "type", "rawInput", "createdAt", "updatedAt") VALUES ('e1', 'Intern', 'Org', 'intern', 'raw', '2026-12-24T00:00:00.000Z', '2026-12-24T00:00:00.000Z')`,
    `INSERT INTO "Highlight" ("id", "experienceId", "title") VALUES ('h1', 'e1', 'A'), ('h2', 'e1', 'B')`,
    `INSERT INTO "Skill" ("id", "name", "createdAt") VALUES ('s1', 'TypeScript', '2026-12-24T00:00:00.000Z')`,
  ], "write");
}

describe("migration runner on a real libSQL database", () => {
  it("applies all of the project's migrations to a fresh database", async () => {
    const { db } = connect(tempUrl("remote.db"));
    const result = await applyMigrations(db, migrations);
    expect(result.applied).toEqual(migrations.map((m) => m.name));
    expect((await remoteStatus(db, migrations)).pending).toEqual([]);
  });

  it("finds nothing to do when Prisma itself recorded every migration", async () => {
    const { client, db } = connect(tempUrl("remote.db"));
    // What `prisma migrate deploy` leaves behind: its table, the schema, one row per migration.
    await client.execute(PRISMA_MIGRATIONS_DDL);
    for (const m of migrations) {
      await client.migrate(splitSqlStatements(m.sql));
      await client.execute({
        sql: `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count") VALUES (?, ?, ?, ?, ?, 1)`,
        args: [crypto.randomUUID(), m.checksum, 1785715283261, m.name, 1785715283256],
      });
    }
    expect((await applyMigrations(db, migrations)).applied).toEqual([]);
  });

  it("keeps child rows when a later migration rebuilds their parent table with foreign keys on", async () => {
    const { client, db } = connect(tempUrl("remote.db"));
    await client.execute("PRAGMA foreign_keys=ON");
    const upTo = migrations.findIndex((m) => m.name.endsWith("_experience_highlights")) + 1;
    await applyMigrations(db, migrations.slice(0, upTo));
    await client.batch([
      `INSERT INTO "Experience" ("id", "title", "org", "type", "rawInput", "updatedAt") VALUES ('e1', 'Intern', 'Org', 'intern', 'raw', '2026-12-24T00:00:00.000Z')`,
      `INSERT INTO "Highlight" ("id", "experienceId") VALUES ('h1', 'e1')`,
    ], "write");
    await applyMigrations(db, migrations);
    expect(await count(client, "Highlight")).toBe(1);
  });

  it("leaves a failed migration unrecorded and its changes undone", async () => {
    const { client, db } = connect(tempUrl("remote.db"));
    const broken = { name: "99_broken", sql: `CREATE TABLE "Half" (x INT);\nINSERT INTO "Missing" VALUES (1);`, checksum: "c" };
    await expect(applyMigrations(db, [...migrations, broken])).rejects.toMatchObject({ code: "MIGRATION_APPLY_FAILED_AFTER", params: { name: "99_broken" } });
    const tables = (await client.execute(`SELECT name FROM sqlite_master WHERE name = 'Half'`)).rows;
    const rows = (await client.execute(`SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name = '99_broken'`)).rows;
    expect({ tables: tables.length, rows: Number(rows[0].n) }).toEqual({ tables: 0, rows: 0 });
  });
});

describe("copy on real libSQL databases", () => {
  async function prepared() {
    const localUrl = tempUrl("local.db");
    const local = connect(localUrl);
    await applyMigrations(local.db, migrations);
    await seed(local.client);
    local.client.close();
    const remoteUrl = tempUrl("remote.db");
    const remote = connect(remoteUrl);
    await applyMigrations(remote.db, migrations);
    const reader = openLocalForReading(localUrl, process.cwd());
    open.push(reader);
    return { localUrl, remoteUrl, remote, reader };
  }

  it("copies every row and reports the counts", async () => {
    const { remote, reader } = await prepared();
    const counts = await copyWhenReady(reader, remote.db, migrations);
    expect(Object.fromEntries(counts.map((c) => [c.name, c.rows]))).toEqual({
      PersonalInfo: 1, Education: 1, Experience: 1, Highlight: 2, Skill: 1, GeneratedResume: 0, ResumeTemplate: 0,
    });
  });

  it("never changes the local file", async () => {
    const { localUrl, remote, reader } = await prepared();
    const path = localUrl.slice("file:".length);
    const before = createHash("sha256").update(readFileSync(path)).digest("hex");
    await copyWhenReady(reader, remote.db, migrations);
    reader.close();
    expect(createHash("sha256").update(readFileSync(path)).digest("hex")).toBe(before);
  });

  it("refuses a second copy because the remote now has data", async () => {
    const { remote, reader } = await prepared();
    await copyWhenReady(reader, remote.db, migrations);
    await expect(copyWhenReady(reader, remote.db, migrations)).rejects.toMatchObject({ info: { code: "REMOTE_NOT_EMPTY" } });
  });

  it("rolls everything back when one insert fails", async () => {
    const { remote, reader } = await prepared();
    // Skill is copied last, so the earlier tables are already inserted when its insert fails.
    await remote.client.execute(`CREATE TRIGGER fail_skill BEFORE INSERT ON "Skill" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    await expect(copyWhenReady(reader, remote.db, migrations)).rejects.toThrow("refused");
    expect(await count(remote.client, "Experience") + await count(remote.client, "Highlight")).toBe(0);
  });

  it("lets the app's Prisma client read the copied rows through the libSQL adapter", async () => {
    const { remoteUrl, remote, reader } = await prepared();
    await copyWhenReady(reader, remote.db, migrations);
    const prisma = new PrismaClient({ adapter: new PrismaLibSql({ url: remoteUrl }) });
    try {
      const experience = await prisma.experience.findUnique({ where: { id: "e1" }, include: { highlights: true } });
      expect(experience?.highlights.map((h) => h.id).sort()).toEqual(["h1", "h2"]);
    } finally {
      await prisma.$disconnect();
    }
  });
});
