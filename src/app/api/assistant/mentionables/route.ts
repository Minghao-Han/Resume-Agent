import { handleMentionables } from "@/lib/agent/assistantHandler";
import { defaultMentionablesDeps } from "@/lib/agent/generateDeps";

/** Every skill the assistant drawer can @-mention. Not cached: it reads the request's headers (local-only check). */
export function GET(request: Request) {
  return handleMentionables(request, defaultMentionablesDeps());
}
