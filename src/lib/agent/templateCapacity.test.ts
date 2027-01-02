import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTemplateCapacityStore, templateCapacityKey } from "./templateCapacity";

describe("template capacity store", () => {
  let dir: string;
  const stats = { highlightCount: 4, pageCount: 1, fillRatio: 0.95, generatedAt: 10 };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "resume-capacity-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("persists a record after reopening and isolates database, template and source version", async () => {
    const path = join(dir, "nested", "capacity.db");
    const key = templateCapacityKey("local-library", "template-1", "source-1");
    const initialStore = createTemplateCapacityStore(path);
    expect(await initialStore.read(key)).toBeNull();
    await initialStore.write(key, stats);

    const reopened = createTemplateCapacityStore(path);
    expect(await reopened.read(key)).toEqual(stats);
    for (const otherKey of [
      templateCapacityKey("other-library", "template-1", "source-1"),
      templateCapacityKey("local-library", "template-2", "source-1"),
      templateCapacityKey("local-library", "template-1", "source-2"),
    ]) {
      expect(await reopened.read(otherKey)).toBeNull();
    }
  });

  it("atomically retains the newest valid record across writers", async () => {
    const path = join(dir, "capacity.db");
    const left = createTemplateCapacityStore(path);
    const right = createTemplateCapacityStore(path);
    const newest = { ...stats, highlightCount: 5, generatedAt: 20 };
    await Promise.all([left.write("key", stats), right.write("key", newest)]);
    await left.write("key", { ...stats, generatedAt: 15 });
    await expect(right.write("key", { ...newest, generatedAt: 30, fillRatio: NaN })).rejects.toThrow();
    expect(await right.read("key")).toEqual(newest);
  });
});
