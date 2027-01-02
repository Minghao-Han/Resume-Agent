import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const capacitySchema = z.object({
  bulletLines: z.number().int().nonnegative().optional(),
  highlightCount: z.number().int().nonnegative(),
  fillRatio: z.number().positive(),
  pageCount: z.number().int().positive(),
  generatedAt: z.number().int().positive(),
});
export type TemplateCapacity = z.infer<typeof capacitySchema>;
export type TemplateCapacityStore = ReturnType<typeof createTemplateCapacityStore>;

export function templateCapacityKey(scope: string, templateId: string, source: string): string {
  return createHash("sha256").update(JSON.stringify([scope, templateId, source])).digest("hex");
}

export function createTemplateCapacityStore(path: string) {
  async function withStore<T>(operation: (client: ReturnType<typeof createClient>) => Promise<T>): Promise<T> {
    await mkdir(dirname(path), { recursive: true });
    const client = createClient({ url: pathToFileURL(path).href });
    try {
      await client.execute(`CREATE TABLE IF NOT EXISTS template_capacity (
        cache_key TEXT PRIMARY KEY,
        generated_at INTEGER NOT NULL,
        stats TEXT NOT NULL
      )`);
      return await operation(client);
    } finally {
      client.close();
    }
  }

  return {
    async read(key: string): Promise<TemplateCapacity | null> {
      return withStore(async (client) => {
        const result = await client.execute({ sql: "SELECT stats FROM template_capacity WHERE cache_key = ?", args: [key] });
        const stats = result.rows[0]?.stats;
        if (typeof stats !== "string") return null;
        try {
          return capacitySchema.safeParse(JSON.parse(stats)).data ?? null;
        } catch {
          return null;
        }
      });
    },
    async write(key: string, stats: TemplateCapacity): Promise<void> {
      const valid = capacitySchema.parse(stats);
      await withStore(async (client) => {
        await client.execute({
          sql: `INSERT INTO template_capacity (cache_key, generated_at, stats) VALUES (?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET generated_at = excluded.generated_at, stats = excluded.stats
            WHERE excluded.generated_at > template_capacity.generated_at`,
          args: [key, valid.generatedAt, JSON.stringify(valid)],
        });
      });
    },
  };
}
