import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../errors";
import { planSchema } from "./plan";
import type { SkillSet } from "./skill";
import type { Tool } from "./tool";
import type { Plan } from "./types";

export type CachedPlan = { key: string; plan: Plan; bindings: Record<number, string> };

export interface CacheFs {
  readFile(path: string): Promise<string | null>; // null when missing
  writeFile(path: string, content: string): Promise<void>; // creates parent dirs
}

/** The plan name cannot be used as a cache file name. A configuration error, not an I/O failure. */
export class InvalidPlanNameError extends AppError {
  constructor(planName: string) {
    super("PLAN_NAME_INVALID", { plan: planName });
    this.name = "InvalidPlanNameError";
  }
}

const PLAN_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;

/** JSON with object keys sorted recursively, so the result ignores key order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}

function byName<T extends { name: string }>(items: Iterable<T>): T[] {
  return [...items].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * `planningInput` is the data the planner was given besides the skills (see `createPlan`): a plan made
 * for one value is not served for another. Leaving it out gives the same key as before it existed.
 */
export function computeCacheKey(planName: string, skills: SkillSet, tools: Tool[], planningInput?: unknown): string {
  const material = {
    planningInput,
    planning: skills.planning?.prompt ?? null,
    plan: skills.plans.get(planName) ?? null,
    steps: byName(skills.steps.values()),
    knowledge: byName(skills.knowledge.values()).map((k) => ({ name: k.name, description: k.description })),
    tools: byName(tools).map((t) => ({ name: t.name, access: t.access, tags: [...(t.tags ?? [])].sort() })),
  };
  return createHash("sha256").update(canonicalJson(material)).digest("hex");
}

const cachedSchema = z.object({
  key: z.string(),
  plan: planSchema,
  bindings: z.record(z.string().regex(/^-?\d+$/), z.string()),
});

export class PlanCache {
  constructor(private readonly dir: string, private readonly fs: CacheFs) {}

  async get(planName: string, key: string): Promise<CachedPlan | null> {
    const path = this.pathFor(planName);
    const raw = await this.fs.readFile(path);
    if (raw === null) return null;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return null;
    }
    const parsed = cachedSchema.safeParse(json);
    if (!parsed.success || parsed.data.key !== key) return null;
    const bindings: Record<number, string> = {};
    for (const [index, skill] of Object.entries(parsed.data.bindings)) bindings[Number(index)] = skill;
    return { key: parsed.data.key, plan: parsed.data.plan, bindings };
  }

  async set(planName: string, value: CachedPlan): Promise<void> {
    await this.fs.writeFile(this.pathFor(planName), JSON.stringify(value, null, 2));
  }

  private pathFor(planName: string): string {
    if (!PLAN_NAME_PATTERN.test(planName)) throw new InvalidPlanNameError(planName);
    return `${this.dir}/${planName}.json`;
  }
}
