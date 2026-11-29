/**
 * Outbox delivery (protocol §7; architecture, "Consent in an integrated app", step 4): events
 * recorded in the app are sent to `POST /v1/events` until core has stored them.
 */
import {
  MAX_EVENTS_PER_BATCH,
  TRANSIENT_REJECTION_REASONS,
  type EventRecord,
  type StoredEvent,
} from "@consentedge/schema";
import type { Context } from "./context.ts";
import { postEvents } from "./core-client.ts";
import { CoreResponseError, EventRefusedError } from "./errors.ts";
import { rejectEvents, type Refusal } from "./state/events.ts";

/** What a delivery did. */
export interface Delivery {
  /** Events core stored, or already had. */
  sent: number;
  /**
   * Events core refused. One refused for a reason that may pass (`in_the_future`,
   * `unknown_purpose`) stays pending and is offered again later; any other is marked `rejected`
   * for good, leaves the synced set, and a refused consent stops counting.
   */
  rejected: number;
}

/** First wait before a refused event is offered again; doubles with every further refusal. */
const RETRY_BASE_MS = 60_000;
/** Longest wait between two offers. */
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
/** How long a transient refusal is retried when no reconciliation limit is configured. */
const RETRY_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;

function withoutId(event: StoredEvent): EventRecord {
  const { id: _id, ...content } = event;
  return content as EventRecord;
}

/**
 * Settles the outbox entries of events core answered for. Delivered ones leave the outbox. A
 * refusal that may pass is tried again with a growing delay, for as long as the reconciliation
 * limit allows an unconfirmed consent to run; after that, and for every other reason, the event
 * is refused for good (see `rejectEvents`). Every refusal is reported through `onError`.
 */
async function settle(
  ctx: Context,
  outcomes: readonly { event: StoredEvent; reason: string | null }[],
): Promise<void> {
  const { db, t } = ctx;
  const now = ctx.now();
  const nowIso = new Date(now).toISOString();
  const refused = outcomes.filter((outcome) => outcome.reason !== null);
  const entries = new Map<
    string,
    { attempts: number; created_at: string; reason: string | null }
  >();
  for (let i = 0; i < refused.length; i += 80) {
    const ids = refused.slice(i, i + 80).map((outcome) => outcome.event.id);
    const { results } = await db
      .prepare(
        `SELECT id, attempts, created_at, reason FROM ${t.outbox}
         WHERE id IN (${ids.map(() => "?").join(", ")})`,
      )
      .bind(...ids)
      .all<{ id: string; attempts: number; created_at: string; reason: string | null }>();
    for (const row of results) entries.set(row.id, row);
  }
  const giveUpAfter = ctx.reconciliationLimitMs ?? RETRY_GIVE_UP_MS;
  const statements: D1PreparedStatement[] = [];
  const final: Refusal[] = [];
  for (const { event, reason } of outcomes) {
    if (reason === null) {
      statements.push(db.prepare(`DELETE FROM ${t.outbox} WHERE id = ?`).bind(event.id));
      continue;
    }
    const entry = entries.get(event.id);
    const age = entry ? now - Date.parse(entry.created_at) : 0;
    const transient =
      (TRANSIENT_REJECTION_REASONS as readonly string[]).includes(reason) && age < giveUpAfter;
    if (!transient) {
      final.push({ event, reason });
      ctx.report("sync", new EventRefusedError(event.id, event.type, reason, false));
      continue;
    }
    const wait = Math.min(RETRY_BASE_MS * 2 ** Math.min(entry?.attempts ?? 0, 20), RETRY_MAX_MS);
    statements.push(
      db
        .prepare(
          `INSERT INTO ${t.outbox} (id, subject, status, reason, attempts, created_at, retry_at)
           VALUES (?1, ?2, 'pending', ?3, 1, ?4, ?5)
           ON CONFLICT (id) DO UPDATE SET
             status = 'pending', reason = ?3, attempts = attempts + 1, retry_at = ?5`,
        )
        .bind(event.id, event.subject, reason, nowIso, new Date(now + wait).toISOString()),
    );
    // Reported when the refusal is new, not at every further attempt.
    if (entry?.reason !== reason) {
      ctx.report("sync", new EventRefusedError(event.id, event.type, reason, true));
    }
  }
  // Whether an event is part of the synced set follows from its outbox entry: the digests of
  // the subjects are computed again.
  for (const subject of new Set(outcomes.map((outcome) => outcome.event.subject))) {
    statements.push(
      db
        .prepare(
          `INSERT INTO ${t.dirty} (subject) VALUES (?)
           ON CONFLICT (subject) DO UPDATE SET seq = seq + 1`,
        )
        .bind(subject),
    );
  }
  if (statements.length > 0) await db.batch(statements);
  await rejectEvents(ctx, final);
}

/**
 * Sends events to core and settles their outbox entries: delivered ones leave the outbox, refused
 * ones are tried again later or marked `rejected` with core's reason. Throws when core cannot be
 * reached or answers with an error; the entries then stay pending.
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
 * Sends every pending outbox entry that is due to core, oldest first. Throws when core cannot be
 * reached; whatever was not delivered stays pending for the next run.
 */
export async function flushOutbox(ctx: Context): Promise<Delivery> {
  await ctx.ready();
  const { db, t } = ctx;
  const total: Delivery = { sent: 0, rejected: 0 };
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT e.body AS body FROM ${t.outbox} o JOIN ${t.events} e ON e.id = o.id
         WHERE o.status = 'pending' AND (o.retry_at IS NULL OR o.retry_at <= ?)
         ORDER BY o.created_at, o.id LIMIT ?`,
      )
      .bind(new Date(ctx.now()).toISOString(), MAX_EVENTS_PER_BATCH)
      .all<{ body: string }>();
    if (results.length === 0) return total;
    const events = results.map((row) => JSON.parse(row.body) as StoredEvent);
    try {
      const delivery = await deliver(ctx, events);
      total.sent += delivery.sent;
      total.rejected += delivery.rejected;
    } catch (error) {
      await db
        .prepare(
          `UPDATE ${t.outbox} SET attempts = attempts + 1
           WHERE status = 'pending' AND retry_at IS NULL`,
        )
        .run();
      throw error;
    }
  }
}

/**
 * Number of outbox entries: `pending` are waiting for core (among them `retrying`, which core
 * refused for a reason that may pass), `rejected` were refused for good.
 */
export async function outboxCounts(
  ctx: Context,
): Promise<{ pending: number; retrying: number; rejected: number }> {
  await ctx.ready();
  const row = await ctx.db
    .prepare(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending,
              COALESCE(SUM(status = 'pending' AND retry_at IS NOT NULL), 0) AS retrying,
              COALESCE(SUM(status = 'rejected'), 0) AS rejected
       FROM ${ctx.t.outbox}`,
    )
    .first<{ pending: number; retrying: number; rejected: number }>();
  return row ?? { pending: 0, retrying: 0, rejected: 0 };
}
