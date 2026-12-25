import { OpenAiLlmClient } from "@/lib/framework";
import { defaultLlmSettingsStore } from "@/lib/agent/runtime";
import { handleTestLlm } from "@/lib/settings/handlers";

export function POST(request: Request) {
  return handleTestLlm(request, defaultLlmSettingsStore(), (config) => new OpenAiLlmClient(config));
}
