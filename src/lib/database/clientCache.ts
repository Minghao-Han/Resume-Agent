import { AppError, errorInfo } from "@/lib/errors";
import { selectionKey, type DatabaseSelection } from "./core.mjs";

export type CacheState<C> = { key: string; client: C } | null;

/**
 * Holds the one database client of the process and rebuilds it when the effective configuration
 * changes, so a database chosen on the settings page takes effect without a restart. The state lives
 * in a holder the caller owns (db.ts keeps it on globalThis across dev hot-reloads).
 */
export class ClientCache<C> {
  constructor(
    private readonly deps: {
      select: () => DatabaseSelection;
      create: (selection: Exclude<DatabaseSelection, { kind: "invalid" }>) => C;
      dispose: (client: C) => void;
    },
    private readonly holder: { state: CacheState<C> } = { state: null },
  ) {}

  /** The client for the current configuration; throws DATABASE_CONFIG_INVALID (caused by the URL's problem) when the Turso URL is unusable. */
  current(): C {
    const selection = this.deps.select();
    if (selection.kind === "invalid") throw new AppError("DATABASE_CONFIG_INVALID", undefined, { causes: [errorInfo(selection.code)] });
    const key = selectionKey(selection);
    const state = this.holder.state;
    if (state !== null && state.key === key) return state.client;
    const client = this.deps.create(selection);
    this.holder.state = { key, client };
    if (state !== null) this.deps.dispose(state.client);
    return client;
  }
}
