/**
 * The app's copy of the events, and the grant state derived from it (protocol §6).
 */
import {
  computeGrant,
  isGrantEvent,
  type Hash,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import type { Context } from "../context.ts";
import { loadSnapshot } from "./snapshot.ts";

/** A grant as the local table holds it. A `granted` row names the revision it was given for. */
export interface LocalGrant {
  state: "granted" | "withdrawn" | "objected";
  revision: number;
  event: Hash;
  occurredAt: string;
}

const GRANT_TYPES = "('granted', 'withdrawn', 'objected')";
const CHUNK = 80;

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** Of the given event IDs, those the local table already holds. */
export async function knownEventIds(ctx: Context, ids: readonly Hash[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const chunk of chunks(ids, CHUNK)) {
    const { results } = await ctx.db
      .prepare(`SELECT id FROM ${ctx.t.events} WHERE id IN (${placeholders(chunk.length)})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const row of results) known.add(row.id);
  }
  return known;
}

/**
 * The grant a set of events gives, in the local table's form: the deciding event by the rules of
 * protocol §6, without comparing its revision to the manifest. That comparison happens when the
 * grant is read, so a newly published revision needs no rewrite of the table.
 */
function decide(events: StoredEvent[], skewWindowMs: number): LocalGrant | undefined {
  // Revisions start at 1, so no `granted` event is "current" here and every one reads `outdated`.
  const grant = computeGrant(events, { currentRevision: 0, skewWindowMs });
  if (grant.state === "none" || grant.state === "granted") return undefined;
  if (grant.revision === undefined || !grant.event || !grant.occurredAt) return undefined;
  return {
    state: grant.state === "outdated" ? "granted" : grant.state,
    revision: grant.revision,
    event: grant.event,
    occurredAt: grant.occurredAt,
  };
}

/** An event core refused for good, with core's reason. */
export interface Refusal {
  event: StoredEvent;
  reason: string;
}

interface Pair {
  subject: string;
  purpose: string;
}

/** One change to the app's copy of the events. */
interface Change {
  /** Events that are new to the app. */
  insert: readonly StoredEvent[];
  /** Whether the new events go into the outbox. */
  outbox: boolean;
  /** Stored events that core refused for good. */
  reject: readonly Refusal[];
  /** Stored events once marked refused that core holds after all. */
  accept: readonly StoredEvent[];
  /** Subjects and purposes whose grant is computed again although no event changed. */
  touch?: readonly Pair[];
}

/** How often a write is planned again after another writer got in between. */
const MAX_WRITE_ATTEMPTS = 12;

function isVersionConflict(error: unknown): boolean {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; depth++) {
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(cause.message)) return true;
    cause = cause.cause;
  }
  return false;
}

function pairsOf(events: Iterable<StoredEvent>): Map<string, Pair> {
  const pairs = new Map<string, Pair>();
  for (const event of events) {
    if (!isGrantEvent(event)) continue;
    pairs.set(`${event.subject}\n${event.purpose}`, {
      subject: event.subject,
      purpose: event.purpose,
    });
  }
  return pairs;
}

/**
 * Plans and writes one change, in one batch: the events, the grants that follow from the full
 * set of each pair's events, a deletion order for each purpose that ended, the digest markers
 * and the outbox entries.
 *
 * The grants are computed from what was read, so the write must fail if anything was written in
 * between: the batch inserts the next version number of every subject whose grants it computed,
 * and the primary key refuses a number another writer took. Throws that conflict; the caller
 * plans again.
 */
async function commit(ctx: Context, change: Change, skewWindowMs: number): Promise<void> {
  const { db, t } = ctx;
  const nowIso = new Date(ctx.now()).toISOString();
  const rejectedIds = new Set(change.reject.map((refusal) => refusal.event.id as string));
  const acceptedIds = new Set(change.accept.map((event) => event.id as string));
  // A refused `granted` is the only refusal that changes a grant; a refused withdrawal or
  // objection keeps counting in the app.
  const touched = pairsOf([
    ...change.insert,
    ...change.reject.map((refusal) => refusal.event).filter((event) => event.type === "granted"),
    ...change.accept.filter((event) => event.type === "granted"),
  ]);
  for (const pair of change.touch ?? []) touched.set(`${pair.subject}\n${pair.purpose}`, pair);
  const bySubject = new Map<string, Pair[]>();
  for (const pair of touched.values()) {
    bySubject.set(pair.subject, [...(bySubject.get(pair.subject) ?? []), pair]);
  }

  const statements: D1PreparedStatement[] = [];
  for (const group of chunks([...bySubject], 20)) {
    // One batch is one transaction: a subject's version and its events are read together.
    const queries = group.flatMap(([subject, pairs]) => [
      db
        .prepare(`SELECT MAX(version) AS version FROM ${t.versions} WHERE subject = ?`)
        .bind(subject),
      ...pairs.flatMap((pair) => [
        db
          .prepare(
            `SELECT e.id AS id, e.body AS body, o.status AS status
             FROM ${t.events} e LEFT JOIN ${t.outbox} o ON o.id = e.id
             WHERE e.subject = ? AND e.purpose = ? AND e.type IN ${GRANT_TYPES}`,
          )
          .bind(pair.subject, pair.purpose),
        db
          .prepare(`SELECT event FROM ${t.grants} WHERE subject = ? AND purpose = ?`)
          .bind(pair.subject, pair.purpose),
      ]),
    ]);
    const reads = await db.batch<Record<string, unknown>>(queries);
    let index = 0;
    for (const [subject, pairs] of group) {
      const version = Number(reads[index++]?.results[0]?.["version"] ?? 0);
      statements.push(
        db
          .prepare(`INSERT INTO ${t.versions} (subject, version) VALUES (?, ?)`)
          .bind(subject, version + 1),
        db
          .prepare(`DELETE FROM ${t.versions} WHERE subject = ? AND version <= ?`)
          .bind(subject, version),
      );
      for (const pair of pairs) {
        const rows = reads[index++]?.results ?? [];
        const previous = reads[index++]?.results[0]?.["event"] as string | undefined;
        const stored = rows.flatMap((row) => {
          const event = JSON.parse(row["body"] as string) as StoredEvent;
          const refused =
            rejectedIds.has(event.id) ||
            (row["status"] === "rejected" && !acceptedIds.has(event.id));
          return refused && event.type === "granted" ? [] : [event];
        });
        const known = new Set(stored.map((event) => event.id as string));
        const added = change.insert.filter(
          (event) =>
            isGrantEvent(event) &&
            event.subject === pair.subject &&
            event.purpose === pair.purpose &&
            !known.has(event.id),
        );
        const grant = decide([...stored, ...added], skewWindowMs);
        if (grant?.event === previous) continue;
        if (!grant) {
          // The only consent there was is one core refused: nothing stands any more.
          statements.push(
            db
              .prepare(`DELETE FROM ${t.grants} WHERE subject = ? AND purpose = ?`)
              .bind(pair.subject, pair.purpose),
          );
        } else {
          statements.push(
            db
              .prepare(
                `INSERT INTO ${t.grants} (subject, purpose, state, revision, event, occurred_at)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (subject, purpose) DO UPDATE SET
                   state = excluded.state, revision = excluded.revision,
                   event = excluded.event, occurred_at = excluded.occurred_at`,
              )
              .bind(
                pair.subject,
                pair.purpose,
                grant.state,
                grant.revision,
                grant.event,
                grant.occurredAt,
              ),
          );
        }
        if (grant?.state !== "granted" && (grant || previous !== undefined)) {
          // The purpose ended for the subject: data stored only for it has to go (C6).
          statements.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO ${t.deletions} (subject, purpose, event, reason, created_at)
                 VALUES (?, ?, ?, ?, ?)`,
              )
              .bind(
                pair.subject,
                pair.purpose,
                grant?.event ?? previous ?? "",
                grant?.state ?? "rejected",
                nowIso,
              ),
          );
        }
      }
    }
  }

  for (const event of change.insert) {
    const named = event as { purpose?: string; document?: string };
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO ${t.events} (id, subject, type, purpose, document, occurred_at, body)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          event.id,
          event.subject,
          event.type,
          named.purpose ?? null,
          named.document ?? null,
          event.occurredAt,
          JSON.stringify(event),
        ),
    );
    if (change.outbox) {
      statements.push(
        db
          .prepare(`INSERT OR IGNORE INTO ${t.outbox} (id, subject, created_at) VALUES (?, ?, ?)`)
          .bind(event.id, event.subject, nowIso),
      );
    }
  }
  for (const { event, reason } of change.reject) {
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
  }
  for (const event of change.accept) {
    statements.push(db.prepare(`DELETE FROM ${t.outbox} WHERE id = ?`).bind(event.id));
  }
  const subjects = new Set(
    [...change.insert, ...change.accept, ...change.reject.map((refusal) => refusal.event)].map(
      (event) => event.subject,
    ),
  );
  for (const subject of subjects) {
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
}

async function write(ctx: Context, plan: () => Promise<Change | null>): Promise<Change | null> {
  await ctx.ready();
  const { skewWindowMs } = await loadSnapshot(ctx);
  for (let attempt = 1; ; attempt++) {
    const change = await plan();
    if (change === null) return null;
    try {
      await commit(ctx, change, skewWindowMs);
      return change;
    } catch (error) {
      if (!isVersionConflict(error) || attempt >= MAX_WRITE_ATTEMPTS) throw error;
    }
  }
}

/**
 * Stores events that are new to the app, in one batch: the events, the grants they change, a
 * deletion order for each purpose they end, the digest marker and, with `outbox`, the outbox
 * entries. Events already stored are skipped. Returns the events that were new.
 *
 * The grant of a subject and purpose is always computed from the full set of its events
 * (protocol §6: "in any arrival order"). Two calls that run at the same time cannot both write a
 * grant from the state before the other: the second one is refused by the database and computes
 * again.
 *
 * The caller has validated the events and their IDs.
 */
export async function applyEvents(
  ctx: Context,
  events: readonly StoredEvent[],
  options: { outbox: boolean },
): Promise<StoredEvent[]> {
  const unique = [...new Map(events.map((event) => [event.id, event])).values()];
  if (unique.length === 0) return [];
  const change = await write(ctx, async () => {
    const known = await knownEventIds(
      ctx,
      unique.map((event) => event.id),
    );
    const fresh = unique.filter((event) => !known.has(event.id));
    return fresh.length === 0
      ? null
      : { insert: fresh, outbox: options.outbox, reject: [], accept: [] };
  });
  return change ? [...change.insert] : [];
}

/**
 * Marks stored events as refused by core for good. They stay in the app's records but leave the
 * synced set (protocol §7: both sides then hold the same set), and a refused `granted` no longer
 * counts: the grant is computed again without it, and if the purpose thereby ends for the
 * subject, a deletion order is written. A refused withdrawal or objection keeps counting in the
 * app: stopping is never undone by a refusal.
 */
export async function rejectEvents(ctx: Context, refusals: readonly Refusal[]): Promise<void> {
  if (refusals.length === 0) return;
  await write(ctx, async () => ({ insert: [], outbox: false, reject: refusals, accept: [] }));
}

/**
 * Takes the refusal mark off events that core turns out to hold: they are part of the synced set
 * again and count like any other.
 */
export async function acceptEvents(ctx: Context, events: readonly StoredEvent[]): Promise<void> {
  if (events.length === 0) return;
  await write(ctx, async () => ({ insert: [], outbox: false, reject: [], accept: events }));
}

/**
 * Computes every stored grant again from its events, after the skew window changed (protocol §6:
 * both sides compute the state by the same rule). Purposes that thereby end get a deletion order
 * like any other.
 */
export async function recomputeGrants(ctx: Context): Promise<void> {
  await ctx.ready();
  let after = { subject: "", purpose: "" };
  for (;;) {
    const { results } = await ctx.db
      .prepare(
        `SELECT DISTINCT subject, purpose FROM ${ctx.t.events}
         WHERE type IN ${GRANT_TYPES} AND (subject > ?1 OR (subject = ?1 AND purpose > ?2))
         ORDER BY subject, purpose LIMIT 50`,
      )
      .bind(after.subject, after.purpose)
      .all<Pair>();
    const last = results.at(-1);
    if (!last) return;
    await write(ctx, async () => ({
      insert: [],
      outbox: false,
      reject: [],
      accept: [],
      touch: results,
    }));
    after = last;
  }
}

/** Of the given event IDs, those the app holds but core refused for good. */
export async function rejectedEventIds(ctx: Context, ids: readonly Hash[]): Promise<Set<string>> {
  const rejected = new Set<string>();
  for (const chunk of chunks(ids, CHUNK)) {
    const { results } = await ctx.db
      .prepare(
        `SELECT id FROM ${ctx.t.outbox}
         WHERE status = 'rejected' AND id IN (${placeholders(chunk.length)})`,
      )
      .bind(...chunk)
      .all<{ id: string }>();
    for (const row of results) rejected.add(row.id);
  }
  return rejected;
}

/** All events the app holds for a subject, ordered by `occurredAt`, then `id`. */
export async function subjectEvents(ctx: Context, subject: SubjectId): Promise<StoredEvent[]> {
  await ctx.ready();
  const { results } = await ctx.db
    .prepare(`SELECT body FROM ${ctx.t.events} WHERE subject = ? ORDER BY occurred_at, id`)
    .bind(subject)
    .all<{ body: string }>();
  return results.map((row) => JSON.parse(row.body) as StoredEvent);
}

/** Events by ID, in no particular order. Unknown IDs are left out. */
export async function eventsById(ctx: Context, ids: readonly Hash[]): Promise<StoredEvent[]> {
  const events: StoredEvent[] = [];
  for (const chunk of chunks(ids, CHUNK)) {
    const { results } = await ctx.db
      .prepare(`SELECT body FROM ${ctx.t.events} WHERE id IN (${placeholders(chunk.length)})`)
      .bind(...chunk)
      .all<{ body: string }>();
    for (const row of results) events.push(JSON.parse(row.body) as StoredEvent);
  }
  return events;
}
