import { defaultDatabaseSettingsStore } from "@/lib/agent/runtime";
import { handleGetDatabaseSettings, handlePutDatabaseSettings } from "@/lib/settings/databaseHandlers";

// The settings file can change at any time; read it on every request, never at build time.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return handleGetDatabaseSettings(request, defaultDatabaseSettingsStore());
}

export function PUT(request: Request) {
  return handlePutDatabaseSettings(request, defaultDatabaseSettingsStore());
}
