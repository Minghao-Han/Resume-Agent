import { defaultDatabaseSettingsStore } from "@/lib/agent/runtime";
import { defaultDatabaseServices } from "@/lib/database/services";
import { handleTestDatabase } from "@/lib/settings/databaseHandlers";

export function POST(request: Request) {
  return handleTestDatabase(request, defaultDatabaseSettingsStore(), defaultDatabaseServices());
}
