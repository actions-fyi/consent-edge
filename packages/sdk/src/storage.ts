/**
 * Storage checks (legal mapping R3: every stored data item names a purpose): a thin wrapper for
 * D1 writes that refuses data the declarations do not cover.
 *
 * Nothing is inferred from SQL. The caller says which declared data items a write stores, and the
 * wrapper checks exactly that list.
 */
import type { SubjectId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { evaluate, loadCheckParties, type CheckOptions } from "./entitlements.ts";
import { StorageRefusedError, type StorageRefusal } from "./errors.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** What a checked write stores, and about whom. */
export interface CheckedWrite extends CheckOptions {
  /** The subject the stored record is about. */
  subject: SubjectId;
  /** The declared data items the write stores, e.g. `["repo.summary"]`. At least one. */
  items: readonly string[];
}

/** A store declared in the manifest, with checked writes. */
export interface CheckedStore {
  /** The store ID, e.g. `d1:summaries`. */
  readonly id: string;
  /** The refusals a write would meet; empty when it may go ahead. */
  check(write: CheckedWrite): Promise<StorageRefusal[]>;
  /**
   * Runs the statements `build` returns, in one batch, if the write may go ahead. Throws
   * {@link StorageRefusedError} otherwise, without calling `build`.
   */
  write(
    write: CheckedWrite,
    build: (db: D1Database) => D1PreparedStatement | D1PreparedStatement[],
  ): Promise<D1Result[]>;
}

/**
 * Wraps writes to one declared store. A write is refused when
 *
 * - the store is not in the published manifest's `stores` (`store_undeclared`),
 * - a data item is not among the store's items, so it names no purpose (`item_undeclared`), or
 * - none of the purposes the item names is entitled for the subject (`not_entitled`).
 *
 * An item that names several purposes may be stored while at least one of them is entitled.
 * A write that lists no items is refused as a whole: it would store something undeclared.
 */
export function checkedStore(ctx: Context, id: string, db: D1Database = ctx.db): CheckedStore {
  async function check(write: CheckedWrite): Promise<StorageRefusal[]> {
    const [snapshot, parties] = await Promise.all([
      loadSnapshot(ctx),
      loadCheckParties(ctx, write.subject, write),
    ]);
    const store = snapshot.manifest?.stores.find((candidate) => candidate.id === id);
    if (!store) return [{ item: id, reason: "store_undeclared" }];
    if (write.items.length === 0) return [{ item: id, reason: "item_undeclared" }];
    const refusals: StorageRefusal[] = [];
    for (const item of new Set(write.items)) {
      const purposes = store.items[item];
      if (!purposes || purposes.length === 0) {
        refusals.push({ item, reason: "item_undeclared" });
      } else if (!purposes.some((purpose) => evaluate(ctx, snapshot, parties, purpose).entitled)) {
        refusals.push({ item, reason: "not_entitled" });
      }
    }
    return refusals;
  }

  return {
    id,
    check,
    async write(write, build) {
      const refusals = await check(write);
      if (refusals.length > 0) throw new StorageRefusedError(id, refusals);
      const statements = build(db);
      return db.batch(Array.isArray(statements) ? statements : [statements]);
    },
  };
}
