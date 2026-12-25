// Real wiring of the generation endpoint, no logic of its own (covered by the manual check).
import { lookup } from "node:dns/promises";
import { prisma } from "@/lib/db";
import type { GenerateDeps } from "./generateHandler";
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

export function defaultGenerateDeps(): GenerateDeps {
  const paths = defaultAppPaths();
  const data = createPrismaResumeData(prisma);
  const engine: TypstEngine = { compileToSvg, measureAutoHeight, countBodyChars };
  return {
    settings: defaultLlmSettingsStore(),
    templateExists: async (id) => (await data.getTemplateSource(id)) !== null,
    startRun({ config, flags, subscribers }) {
      // A fresh registry and runtime (so a fresh EventBus) for every run.
      const tools = buildResumeTools({ data, engine, fetch: globalThis.fetch, lookup: lookupAll });
      const { runtime } = createRun({ config, flags, paths, tools, policy: RESUME_SKILL_POLICY, subscribers });
      return { runtime, engine, data };
    },
  };
}
