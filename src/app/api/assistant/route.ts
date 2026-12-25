import { handleAssistant } from "@/lib/agent/assistantHandler";
import { defaultAssistantDeps } from "@/lib/agent/generateDeps";

// POST route handlers are never cached; the SSE response streams as the run goes on
// (Cache-Control: no-cache, no-transform and X-Accel-Buffering: no are set by the channel).
export function POST(request: Request) {
  return handleAssistant(request, defaultAssistantDeps());
}
