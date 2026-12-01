/**
 * Outbox delivery (protocol §9, "Sending"): events recorded in the app are sent to
 * `POST /v1/events` until core has stored them. Nothing is given up on: a record core cannot
 * take yet stays in the app's database and is offered again by every scheduled run (protocol
 * §11, "Waiting records").
 */
import {
  MAX_EVENTS_PER_BATCH,
  TRANSIENT_REJECTION_REASONS,
  type EventRecord,
  type StoredEvent,
} from "@consentedge/schema";
import { postEvents } from "./core-client.ts";
import { CoreResponseError, EventRefusedError } from "./errors.ts";
import type { Instance } from "./instance.ts";
import { chunks, dirtyStatement } from "./state/events.ts";

/** What a delivery did. */
export interface Delivery {
  /** Events core stored, or already had. */
  sent: number;
  /**
   * Events core refused. One refused for a reason that may pass (`in_the_future`,
   * `unknown_declaration`) stays pending and is offered again until core takes it; any other
   * is a final answer of core: the event is marked `rejected` and leaves the synced set. A
   * refused withdrawal keeps counting in the app: stopping is never undone by a refusal.
   */
  rejected: number;
}

/** First wait before a refused event is offered again; doubles with every further refusal. */
const RETRY_BASE_MS = 60_000;
/** Longest wait between two offers. */
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;

function withoutId(event: StoredEvent): EventRecord {
  const { id: _id, ...content } = event;
  return content as EventRecord;
}

/**
 * Settles the outbox entries of events core answered for. Delivered ones leave the outbox. A
 * refusal that may pass is tried again with a growing delay, at most six hours, until core
 * takes the event. For every other reason core's answer is final. Every new refusal is reported
 * through `onError`.
 */
async function settle(
  inst: Instance,
  outcomes: readonly { event: StoredEvent; reason: string | null }[],
): Promise<void> {
  const { db, t } = inst;
  const now = inst.now();
  const nowIso = new Date(now).toISOString();
  const entries = new Map<
    string,
    { attempts: number; created_at: string; reason: string | null }
  >();
  for (const chunk of chunks(outcomes.filter((outcome) => outcome.reason !== null))) {
    const ids = chunk.map((outcome) => outcome.event.id);
    const { results } = await db
      .prepare(
        `SELECT id, attempts, created_at, reason FROM ${t.outbox}
         WHERE id IN (${ids.map(() => "?").join(", ")})`,
      )
      .bind(...ids)
      .all<{ id: string; attempts: number; created_at: string; reason: string | null }>();
    for (const row of results) entries.set(row.id, row);
  }
  const statements: D1PreparedStatement[] = [];
  for (const { event, reason } of outcomes) {
    if (reason === null) {
      statements.push(db.prepare(`DELETE FROM ${t.outbox} WHERE id = ?`).bind(event.id));
      continue;
    }
    const entry = entries.get(event.id);
    const transient = (TRANSIENT_REJECTION_REASONS as readonly string[]).includes(reason);
    if (!transient) {
      statements.push(
        db
          .prepare(
            `INSERT INTO ${t.outbox} (id, subject, status, reason, created_at)
             VALUES (?, ?, 'rejected', ?, ?)
             ON CONFLICT (id) DO UPDATE SET
               status = 'rejected', reason = excluded.reason, retry_at = NULL`,
          )
          .bind(event.id, event.subject, reason, nowIso),
      );
      inst.report("sync", new EventRefusedError(event.id, reason, false));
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
      inst.report("sync", new EventRefusedError(event.id, reason, true));
    }
  }
  // Whether an event is part of the synced set follows from its outbox entry: the digests of
  // the subjects are computed again.
  for (const subject of new Set(outcomes.map((outcome) => outcome.event.subject))) {
    statements.push(dirtyStatement(inst, subject));
  }
  for (const batch of chunks(statements, 90)) await db.batch(batch);
}

/**
 * Sends events to core and settles their outbox entries. Throws when core cannot be reached or
 * answers with an error; the entries then stay pending.
 *
 * Core refuses a whole batch if one event is malformed. The batch is then sent one by one, so
 * that one bad event cannot hold back the others.
 */
export async function deliver(inst: Instance, events: readonly StoredEvent[]): Promise<Delivery> {
  const delivery: Delivery = { sent: 0, rejected: 0 };
  for (const batch of chunks(events, MAX_EVENTS_PER_BATCH)) {
    let results: { status: string; reason?: string; id: string }[];
    try {
      results = (await postEvents(inst, batch.map(withoutId))).results;
    } catch (error) {
      if (!(error instanceof CoreResponseError) || error.code !== "invalid_event") throw error;
      if (batch.length === 1 && batch[0]) {
        await settle(inst, [{ event: batch[0], reason: "invalid_event" }]);
        delivery.rejected++;
        continue;
      }
      for (const event of batch) {
        const single = await deliver(inst, [event]);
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
    await settle(inst, outcomes);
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
export async function flushOutbox(inst: Instance): Promise<Delivery> {
  await inst.ready();
  const { db, t } = inst;
  const total: Delivery = { sent: 0, rejected: 0 };
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT e.body AS body FROM ${t.outbox} o JOIN ${t.events} e ON e.id = o.id
         WHERE o.status = 'pending' AND (o.retry_at IS NULL OR o.retry_at <= ?)
         ORDER BY o.created_at, o.id LIMIT ?`,
      )
      .bind(new Date(inst.now()).toISOString(), MAX_EVENTS_PER_BATCH)
      .all<{ body: string }>();
    if (results.length === 0) return total;
    const events = results.map((row) => JSON.parse(row.body) as StoredEvent);
    try {
      const delivery = await deliver(inst, events);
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
 * The records the app holds for retry because core has not taken them yet (protocol §11,
 * "Waiting records"): the pending events of the outbox and the deletion tasks not yet sent.
 * `since` is when the oldest of them was made; `null` exactly when nothing waits.
 */
export async function waitingRecords(
  inst: Instance,
): Promise<{ waiting: number; since: string | null }> {
  await inst.ready();
  const row = await inst.db
    .prepare(
      `SELECT COUNT(*) AS waiting, MIN(created_at) AS since FROM (
         SELECT created_at FROM ${inst.t.outbox} WHERE status = 'pending'
         UNION ALL
         SELECT created_at FROM ${inst.t.tasks} WHERE status = 'pending'
       )`,
    )
    .first<{ waiting: number; since: string | null }>();
  return { waiting: row?.waiting ?? 0, since: row?.since ?? null };
}

/**
 * Number of outbox entries: `pending` are waiting for core (among them `retrying`, which core
 * refused for a reason that may pass), `rejected` were refused for good.
 */
export async function outboxCounts(
  inst: Instance,
): Promise<{ pending: number; retrying: number; rejected: number }> {
  await inst.ready();
  const row = await inst.db
    .prepare(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending,
              COALESCE(SUM(status = 'pending' AND retry_at IS NOT NULL), 0) AS retrying,
              COALESCE(SUM(status = 'rejected'), 0) AS rejected
       FROM ${inst.t.outbox}`,
    )
    .first<{ pending: number; retrying: number; rejected: number }>();
  return row ?? { pending: 0, retrying: 0, rejected: 0 };
}
