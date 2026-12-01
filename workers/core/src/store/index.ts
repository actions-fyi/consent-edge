/**
 * The store layer. The only place in core that may import Drizzle or touch the D1 binding
 * (`pnpm lint` checks it). Everything else uses the {@link Store} interface.
 */
import { sql } from "drizzle-orm";
import { appStore } from "./d1/apps.ts";
import { openDb } from "./d1/db.ts";
import { eventStore } from "./d1/events.ts";
import { policyStore } from "./d1/policy.ts";
import { proofStore, reportStore } from "./d1/reports.ts";
import { archiveStore, requestStore, tokenStore } from "./d1/requests.ts";
import { deletionTaskStore, waitingStore } from "./d1/tasks.ts";
import { settingsStore } from "./d1/settings.ts";
import type { Store } from "./store.ts";

export type * from "./store.ts";
export type * from "./types.ts";
export { StoreBusyError } from "./types.ts";
export { ensureSchema, forgetSchema, MIGRATIONS } from "./migrate.ts";
export type { Migration, MigrationEnv, SchemaReport } from "./migrate.ts";
export { MigrationLock } from "./migration-lock.ts";

/** Opens the store for the given Worker environment. The schema must be current: see `ensureSchema`. */
export function openStore(env: Pick<Env, "DB">): Store {
  const db = openDb(env.DB);
  return {
    async ping() {
      const row = await db.get<{ ok: number }>(sql`select 1 as ok`);
      return row?.ok === 1;
    },
    ...appStore(db),
    ...policyStore(db),
    ...proofStore(db),
    ...reportStore(db),
    ...eventStore(db),
    ...settingsStore(db),
    ...requestStore(db),
    ...deletionTaskStore(db),
    ...waitingStore(db),
    ...tokenStore(db),
    ...archiveStore(db),
  };
}
