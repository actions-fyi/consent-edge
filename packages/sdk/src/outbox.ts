/**
 * Outbox delivery (protocol §7; architecture, "Consent in an integrated app", step 4): events
 * recorded in the app are sent to `POST /v1/events` until core has stored them.
 */
import { MAX_EVENTS_PER_BATCH, type EventRecord, type StoredEvent } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { postEvents } from "./core-client.ts";
import { CoreResponseError } from "./errors.ts";

/** What a delivery did. */
export interface Delivery {
  /** Events core stored, or already had. */
  sent: number;
  /** Events core refused. They stay in the outbox as `rejected` and are not sent again. */
  rejected: number;
}

function withoutId(event: StoredEvent): EventRecord {
  const { id: _id, ...content } = event;
  return content as EventRecord;
}

async function settle(
  ctx: Context,
  outcomes: readonly { event: StoredEvent; reason: string | null }[],
): Promise<void> {
  const { db, t } = ctx;
  const nowIso = new Date(ctx.now()).toISOString();
  await db.batch(
    outcomes.map(({ event, reason }) =>
      reason === null
        ? db.prepare(`DELETE FROM ${t.outbox} WHERE id = ?`).bind(event.id)
        : db
            .prepare(
              `INSERT INTO ${t.outbox} (id, subject, status, reason, created_at)
               VALUES (?, ?, 'rejected', ?, ?)
               ON CONFLICT (id) DO UPDATE SET status = 'rejected', reason = excluded.reason`,
            )
            .bind(event.id, event.subject, reason, nowIso),
    ),
  );
}

/**
 * Sends events to core and settles their outbox entries: delivered ones leave the outbox, refused
 * ones are marked `rejected` with core's reason. Throws when core cannot be reached or answers
 * with an error; the entries then stay pending.
 *
 * Core refuses a whole batch if one event is malformed. The batch is then sent one by one, so
 * that one bad event cannot hold back the others.
 */
export async function deliver(ctx: Context, events: readonly StoredEvent[]): Promise<Delivery> {
  const delivery: Delivery = { sent: 0, rejected: 0 };
  for (let i = 0; i < events.length; i += MAX_EVENTS_PER_BATCH) {
    const batch = events.slice(i, i + MAX_EVENTS_PER_BATCH);
    let results: { status: string; reason?: string; id: string }[];
    try {
      results = (await postEvents(ctx, batch.map(withoutId))).results;
    } catch (error) {
      if (!(error instanceof CoreResponseError) || error.code !== "invalid_event") throw error;
      if (batch.length === 1 && batch[0]) {
        await settle(ctx, [{ event: batch[0], reason: "invalid_event" }]);
        delivery.rejected++;
        continue;
      }
      for (const event of batch) {
        const single = await deliver(ctx, [event]);
        delivery.sent += single.sent;
        delivery.rejected += single.rejected;
      }
      continue;
    }
    const outcomes = batch.map((event, index) => {
      const result = results[index];
      if (!result || result.id !== event.id) {
        throw new CoreResponseError("Core computed another ID for an event", 200);
      }
      return { event, reason: result.status === "rejected" ? (result.reason ?? "rejected") : null };
    });
    await settle(ctx, outcomes);
    for (const outcome of outcomes) {
      if (outcome.reason === null) delivery.sent++;
      else delivery.rejected++;
    }
  }
  return delivery;
}

/**
 * Sends every pending outbox entry to core, oldest first. Throws when core cannot be reached;
 * whatever was not delivered stays pending for the next run.
 */
export async function flushOutbox(ctx: Context): Promise<Delivery> {
  await ctx.ready();
  const { db, t } = ctx;
  const total: Delivery = { sent: 0, rejected: 0 };
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT e.body AS body FROM ${t.outbox} o JOIN ${t.events} e ON e.id = o.id
         WHERE o.status = 'pending' ORDER BY o.created_at, o.id LIMIT ?`,
      )
      .bind(MAX_EVENTS_PER_BATCH)
      .all<{ body: string }>();
    if (results.length === 0) return total;
    const events = results.map((row) => JSON.parse(row.body) as StoredEvent);
    try {
      const delivery = await deliver(ctx, events);
      total.sent += delivery.sent;
      total.rejected += delivery.rejected;
    } catch (error) {
      await db
        .prepare(`UPDATE ${t.outbox} SET attempts = attempts + 1 WHERE status = 'pending'`)
        .run();
      throw error;
    }
  }
}

/** Number of outbox entries by status. */
export async function outboxCounts(ctx: Context): Promise<{ pending: number; rejected: number }> {
  await ctx.ready();
  const { results } = await ctx.db
    .prepare(`SELECT status, COUNT(*) AS n FROM ${ctx.t.outbox} GROUP BY status`)
    .all<{ status: string; n: number }>();
  const counts = { pending: 0, rejected: 0 };
  for (const row of results) {
    if (row.status === "pending") counts.pending = row.n;
    if (row.status === "rejected") counts.rejected = row.n;
  }
  return counts;
}
