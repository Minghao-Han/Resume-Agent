// Real wiring of the agent endpoints, no logic of its own (covered by the manual check).
import { lookup } from "node:dns/promises";
import type { AgentFlags, EventSubscriber, LlmConfig } from "@/lib/framework";
import { prisma } from "@/lib/db";
import type { DistillHandlerDeps } from "./distillHandler";
import type { GenerateDeps } from "./generateHandler";
import type { WorkflowDeps } from "./resumeWorkflow";
import { createRun, defaultAppPaths, defaultLlmSettingsStore } from "./runtime";
import { buildResumeTools } from "./tools";
import { RESUME_SKILL_POLICY } from "./tools/policy";
import { createPrismaResumeData } from "./tools/resumeData";
import type { TypstEngine } from "./typstCheck";
import { compileToSvg, countBodyChars, measureAutoHeight } from "./typstServerCompile";

/** Every A and AAAA address of the name, so fetch_url can refuse a host with any private address. */
async function lookupAll(hostname: string): Promise<string[]> {
  const addresses = await lookup(hostname, { all: true });
  return addresses.map((entry) => entry.address);
}

type StartArgs = { config: LlmConfig; flags: AgentFlags; subscribers: EventSubscriber[] };

/** A fresh registry with every tool and a fresh runtime (so a fresh EventBus) for every run. */
function startRun({ config, flags, subscribers }: StartArgs): WorkflowDeps {
  const data = createPrismaResumeData(prisma);
  const engine: TypstEngine = { compileToSvg, measureAutoHeight, countBodyChars };
  // One registry holds all tools: every run checks the tools that any step skill names.
  const tools = buildResumeTools({ data, engine, fetch: globalThis.fetch, lookup: lookupAll });
  const { runtime } = createRun({
    config, flags, paths: defaultAppPaths(), tools, policy: RESUME_SKILL_POLICY, subscribers,
  });
  return { runtime, engine, data };
}

export function defaultGenerateDeps(): GenerateDeps {
  const data = createPrismaResumeData(prisma);
  return {
    settings: defaultLlmSettingsStore(),
    templateExists: async (id) => (await data.getTemplateSource(id)) !== null,
    startRun,
  };
}

export function defaultDistillDeps(): DistillHandlerDeps {
  return { settings: defaultLlmSettingsStore(), startRun };
}
