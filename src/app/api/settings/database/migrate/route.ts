import { defaultDatabaseSettingsStore } from "@/lib/agent/runtime";
import { defaultDatabaseServices } from "@/lib/database/services";
import { handleMigrateDatabase } from "@/lib/settings/databaseHandlers";

export function POST(request: Request) {
  return handleMigrateDatabase(request, defaultDatabaseSettingsStore(), defaultDatabaseServices());
}
