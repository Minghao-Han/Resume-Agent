import { NextResponse } from "next/server";
import { z } from "zod";
import { errorCodeResponse, errorInfoResponse, jsonContentTypeError } from "@/lib/apiError";
import { AppError } from "@/lib/errors";
import { localOnlyError } from "@/lib/localOnly";
import { MigrationError, selectDatabase } from "@/lib/database/core.mjs";
import { databaseErrorInfo, type RemoteStatus, type TableCount } from "@/lib/database/remote";
import { databaseSettingsInputSchema, type DatabaseSettingsStore } from "./databaseSettings";
import { invalidBody, maskedErrorResponse, readJson } from "./handlers";
import { maskErrorInfo } from "./llmSettings";

type Store = Pick<DatabaseSettingsStore, "view" | "save" | "source">;

export type TursoTarget = { url: string; authToken: string };

/** The real work, injected so tests need no database. Every action uses the SAVED configuration. */
export type DatabaseServices = {
  status(target: TursoTarget): Promise<RemoteStatus>;
  migrate(target: TursoTarget): Promise<{ applied: string[]; alreadyApplied: string[]; checksumMismatch: string[] }>;
  copy(target: TursoTarget): Promise<TableCount[]>;
};

export const DATABASE_TEST_TIMEOUT_MS = 20000;

// The actions always use the saved configuration, so their body carries nothing.
const emptyBodySchema = z.object({}).strict();

/** Guard, content type and the empty body shared by the three actions; a Response when refused. */
async function actionPreamble(request: Request): Promise<Response | null> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return contentTypeError;
  const parsed = emptyBodySchema.safeParse(await readJson(request));
  return parsed.success ? null : invalidBody(parsed.error.issues);
}

/** The saved Turso target, or the 400 that explains why there is none. */
async function savedTarget(store: Store): Promise<TursoTarget | Response> {
  const selection = selectDatabase(await store.source());
  if (selection.kind === "local") return errorCodeResponse("TURSO_NOT_CONFIGURED", 400);
  if (selection.kind === "invalid") return errorCodeResponse(selection.code, 400);
  return { url: selection.url, authToken: selection.authToken };
}

export async function handleGetDatabaseSettings(request: Request, store: Store): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  try {
    return NextResponse.json(await store.view());
  } catch (err) {
    return maskedErrorResponse(err, "");
  }
}

export async function handlePutDatabaseSettings(request: Request, store: Store): Promise<Response> {
  const notLocal = localOnlyError(request);
  if (notLocal) return notLocal;
  const contentTypeError = jsonContentTypeError(request);
  if (contentTypeError) return contentTypeError;
  const parsed = databaseSettingsInputSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    // Name the URL problem with its own code (generic, never the submitted value); anything else lists field names only.
    if (parsed.error.issues.some((issue) => issue.path[0] === "tursoUrl")) {
      return errorCodeResponse("TURSO_URL_INVALID", 400, undefined, { issues: ["tursoUrl"] });
    }
    return invalidBody(parsed.error.issues);
  }
  try {
    // Pointing the saved token at a different database needs the token typed again, so a request that
    // slipped past the local-only check still cannot send the saved token elsewhere.
    const saved = await store.view();
    const { tursoUrl, authToken } = parsed.data;
    if (saved.authTokenSet && authToken === "" && tursoUrl !== "" && tursoUrl !== saved.tursoUrl) {
      return errorCodeResponse("TURSO_TOKEN_REQUIRED", 400, undefined, { issues: ["authToken"] });
    }
    return NextResponse.json(await store.save(parsed.data));
  } catch (err) {
    return maskedErrorResponse(err, parsed.data.authToken);
  }
}

/** Reachability, tables and pending migrations of the saved Turso database; failures come back as `{ ok: false }`. */
export async function handleTestDatabase(
  request: Request, store: Store, services: DatabaseServices, timeoutMs = DATABASE_TEST_TIMEOUT_MS,
): Promise<Response> {
  const refused = await actionPreamble(request);
  if (refused) return refused;
  let target: TursoTarget | Response;
  try {
    target = await savedTarget(store);
  } catch (err) {
    return maskedErrorResponse(err, "");
  }
  if (target instanceof Response) return target;
  const { authToken } = target;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError("DATABASE_TEST_TIMEOUT")), timeoutMs);
  });
  try {
    const status = await Promise.race([services.status(target), timeout]);
    return NextResponse.json({ ok: true, ...status });
  } catch (err) {
    return NextResponse.json({ ok: false, error: maskErrorInfo(databaseErrorInfo(err, "DATABASE_CONNECTION_FAILED"), authToken) });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleMigrateDatabase(request: Request, store: Store, services: DatabaseServices): Promise<Response> {
  const refused = await actionPreamble(request);
  if (refused) return refused;
  let authToken = "";
  try {
    const target = await savedTarget(store);
    if (target instanceof Response) return target;
    authToken = target.authToken;
    return NextResponse.json(await services.migrate(target));
  } catch (err) {
    const info = maskErrorInfo(databaseErrorInfo(err), authToken);
    if (err instanceof MigrationError) return errorInfoResponse(info, 409, { applied: err.applied });
    return errorInfoResponse(info, 500);
  }
}

export async function handleCopyDatabase(request: Request, store: Store, services: DatabaseServices): Promise<Response> {
  const refused = await actionPreamble(request);
  if (refused) return refused;
  let authToken = "";
  try {
    const target = await savedTarget(store);
    if (target instanceof Response) return target;
    authToken = target.authToken;
    return NextResponse.json({ tables: await services.copy(target) });
  } catch (err) {
    return errorInfoResponse(maskErrorInfo(databaseErrorInfo(err), authToken), err instanceof AppError ? err.status : 500);
  }
}
