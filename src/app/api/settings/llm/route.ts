import { defaultLlmSettingsStore } from "@/lib/agent/runtime";
import { handleGetLlmSettings, handlePutLlmSettings } from "@/lib/settings/handlers";

// The settings file can change at any time; read it on every request, never at build time.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handleGetLlmSettings(request, defaultLlmSettingsStore());
}

export function PUT(request: Request) {
  return handlePutLlmSettings(request, defaultLlmSettingsStore());
}
