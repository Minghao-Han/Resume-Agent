// Real wiring of the agent endpoints, no logic of its own (covered by the manual check).
import { lookup } from "node:dns/promises";
import { join } from "node:path";
import type { AgentFlags, EventSubscriber, LlmConfig } from "@/lib/framework";
import { captureResumeDatabase, prisma } from "@/lib/db";
import type { AssistantHandlerDeps, MentionablesDeps } from "./assistantHandler";
import type { AssistantDeps } from "./assistantWorkflow";
import type { DistillHandlerDeps } from "./distillHandler";
import type { GenerateDeps } from "./generateHandler";
import type { WorkflowDeps } from "./resumeWorkflow";
import { createRun, createSkillFs, defaultAppPaths, defaultLlmSettingsStore, onlySkill, withoutSkill } from "./runtime";
import { ASSISTANT_SKILL, loadCatalog, mentionableSkillNames, skillRootsOf } from "./skillCatalog";
import { buildResumeTools } from "./tools";
import { RESUME_SKILL_POLICY } from "./tools/policy";
import { createPrismaResumeData, type ResumeData } from "./tools/resumeData";
import { buildAssistantTools, nodeSkillDirFs } from "./tools/skillAdminTools";
import { createTemplateCapacityStore } from "./templateCapacity";
import type { TypstEngine } from "./typstCheck";
import { compileToSvg, countBodyChars, measureAutoHeight, measureBodyTypography } from "./typstServerCompile";

/** Every A and AAAA address of the name, so fetch_url can refuse a host with any private address. */
async function lookupAll(hostname: string): Promise<string[]> {
  const addresses = await lookup(hostname, { all: true });
  return addresses.map((entry) => entry.address);
}

type StartArgs = { config: LlmConfig; flags: AgentFlags; subscribers: EventSubscriber[] };

function resumeTools(engine: TypstEngine, data = createPrismaResumeData(prisma)) {
  return buildResumeTools({ data, engine, fetch: globalThis.fetch, lookup: lookupAll });
}

const engine = (): TypstEngine => ({ compileToSvg, measureAutoHeight, countBodyChars, measureBodyTypography });

/** A fresh registry with every resume tool and a fresh runtime (so a fresh EventBus) for every run. */
function startRun({ config, flags, subscribers }: StartArgs): WorkflowDeps {
  const typst = engine();
  // One registry holds all resume tools: every run checks the tools that any step skill names. The assistant
  // skill names the skill tools, which are not in it, so resume runs do not see that skill at all.
  const paths = defaultAppPaths();
  const { client, scope } = captureResumeDatabase();
  const source = createPrismaResumeData(client);
  let experiences: ReturnType<ResumeData["listExperiences"]> | undefined;
  const data = { ...source, listExperiences: () => experiences ??= source.listExperiences() };
  const tools = resumeTools(typst, data);
  const { runtime } = createRun({
    config, flags, paths, tools, resolveSubmission: tools.resolveSubmission, policy: RESUME_SKILL_POLICY, subscribers,
    skillView: withoutSkill(ASSISTANT_SKILL),
  });
  return {
    runtime, engine: typst, data, resumeDrafts: tools.resumeDrafts,
    ...(scope ? {
      templateCapacity: { scope, store: createTemplateCapacityStore(join(paths.dataDir, "storage", "agent", "template-capacity.db")) },
    } : {}),
  };
}

/** An assistant run: the skill tools only, and only the assistant skill (so a broken skill cannot stop the drawer). */
function startAssistantRun({ config, flags, subscribers }: StartArgs): AssistantDeps {
  const paths = defaultAppPaths();
  const tools = buildAssistantTools({
    roots: skillRootsOf(paths.skillRoots), fs: createSkillFs(), dirs: nodeSkillDirFs, resumeTools: resumeTools(engine()).list(),
  });
  const { runtime } = createRun({ config, flags, paths, tools, subscribers, skillView: onlySkill(ASSISTANT_SKILL) });
  return { runtime };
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

export function defaultAssistantDeps(): AssistantHandlerDeps {
  return { settings: defaultLlmSettingsStore(), startRun: startAssistantRun };
}

export function defaultMentionablesDeps(): MentionablesDeps {
  return {
    async skillNames() {
      const catalog = await loadCatalog(skillRootsOf(defaultAppPaths().skillRoots), createSkillFs(), { resume: [], assistant: [] });
      return mentionableSkillNames(catalog);
    },
  };
}
