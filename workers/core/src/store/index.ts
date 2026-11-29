/**
 * The store layer. The only place in core that may import Drizzle or touch the D1 binding.
 * Placeholder: opens the database and answers a liveness query.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

/** A handle on the deployment's store. */
export interface Store {
  /** Resolves to true when the database answers. */
  ping(): Promise<boolean>;
}

/** Opens the store for the given Worker environment. */
export function openStore(env: Pick<Env, "DB">): Store {
  const db = drizzle(env.DB);
  return {
    async ping() {
      const row = await db.get<{ ok: number }>(sql`select 1 as ok`);
      return row?.ok === 1;
    },
  };
}
