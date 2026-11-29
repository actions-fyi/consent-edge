/**
 * Deletion after a withdrawal or objection (legal mapping C6: delete data stored only for a
 * withdrawn purpose).
 *
 * `applyEvents` writes a deletion order in the same batch as the event that ends a purpose. This
 * module carries the orders out by calling the app's per-purpose deletion callback, and keeps an
 * order pending until the callback has succeeded.
 */
import type { Hash, PurposeId, SubjectId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { purposeStoreItems } from "./declared.ts";
import { MissingCallbackError } from "./errors.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** What one run of {@link processDeletions} did. */
export interface DeletionRun {
  /** Orders whose callback ran and succeeded. */
  done: number;
  /** Orders dropped because the subject granted the purpose again in the meantime. */
  superseded: number;
  /**
   * Orders for purposes without a registered callback that keep nothing for themselves alone.
   * Closed; there was nothing to delete.
   */
  withoutCallback: number;
  /**
   * Orders for purposes that keep data for themselves alone and have no registered callback.
   * They stay pending and are reported through `onError` until a callback is registered.
   */
  unhandled?: number;
  /** Orders whose callback threw. They stay pending and are tried again. */
  failed: number;
}

interface Order {
  subject: SubjectId;
  purpose: PurposeId;
  event: Hash;
  reason: "withdrawn" | "objected" | "rejected";
}

/**
 * Carries out pending deletion orders, oldest and least-tried first. With `subject`, only that
 * subject's. Never throws because of a callback: failures are reported through `onError`.
 */
export async function processDeletions(
  ctx: Context,
  options: { subject?: SubjectId; limit?: number } = {},
): Promise<DeletionRun> {
  await ctx.ready();
  const { db, t } = ctx;
  const run: DeletionRun = { done: 0, superseded: 0, withoutCallback: 0, failed: 0 };
  const { results: orders } = await db
    .prepare(
      `SELECT subject, purpose, event, reason FROM ${t.deletions}
       WHERE status = 'pending' AND (?1 IS NULL OR subject = ?1)
       ORDER BY attempts, created_at LIMIT ?2`,
    )
    .bind(options.subject ?? null, options.limit ?? 50)
    .all<Order>();
  if (orders.length === 0) return run;

  const snapshot = await loadSnapshot(ctx);
  // A purpose withdrawn after it left the published manifest is still declared at build time.
  const manifest = snapshot.manifest ?? ctx.generated.manifest;

  const finish = (order: Order, status: string): Promise<unknown> =>
    db
      .prepare(
        `UPDATE ${t.deletions} SET status = ?, finished_at = ?
         WHERE subject = ? AND purpose = ? AND event = ?`,
      )
      .bind(status, new Date(ctx.now()).toISOString(), order.subject, order.purpose, order.event)
      .run();

  const missing = new Set<PurposeId>();
  for (const order of orders) {
    const grant = await db
      .prepare(`SELECT state FROM ${t.grants} WHERE subject = ? AND purpose = ?`)
      .bind(order.subject, order.purpose)
      .first<{ state: string }>();
    if (grant?.state === "granted") {
      await finish(order, "superseded");
      run.superseded++;
      continue;
    }
    const callback = ctx.options.deletion?.[order.purpose];
    const items = purposeStoreItems(manifest, order.purpose);
    if (!callback) {
      if (items.exclusive.length === 0) {
        await finish(order, "no_callback");
        run.withoutCallback++;
        continue;
      }
      // Data is kept only for the purpose that ended and nothing can delete it: the order
      // stays owed (C6) and the app is told, at every run, until it registers a callback.
      await db
        .prepare(
          `UPDATE ${t.deletions} SET attempts = attempts + 1
           WHERE subject = ? AND purpose = ? AND event = ?`,
        )
        .bind(order.subject, order.purpose, order.event)
        .run();
      missing.add(order.purpose);
      run.unhandled = (run.unhandled ?? 0) + 1;
      continue;
    }
    try {
      await callback({ ...order, ...items });
      await finish(order, "done");
      run.done++;
    } catch (error) {
      await db
        .prepare(
          `UPDATE ${t.deletions} SET attempts = attempts + 1
           WHERE subject = ? AND purpose = ? AND event = ?`,
        )
        .bind(order.subject, order.purpose, order.event)
        .run();
      ctx.report("deletion", error);
      run.failed++;
    }
  }
  if (missing.size > 0) ctx.report("deletion", new MissingCallbackError("deletion", [...missing]));
  return run;
}
