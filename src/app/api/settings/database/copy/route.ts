import { defaultDatabaseSettingsStore } from "@/lib/agent/runtime";
import { defaultDatabaseServices } from "@/lib/database/services";
import { handleCopyDatabase } from "@/lib/settings/databaseHandlers";

export function POST(request: Request) {
  return handleCopyDatabase(request, defaultDatabaseSettingsStore(), defaultDatabaseServices());
}
