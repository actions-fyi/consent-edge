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

/**
 * Stores events that are new to the app, in one batch: the events, the grants they change, a
 * deletion order for each purpose they end, the digest marker and, with `outbox`, the outbox
 * entries. Events already stored are skipped. Returns the events that were new.
 *
 * The caller has validated the events and their IDs.
 */
export async function applyEvents(
  ctx: Context,
  events: readonly StoredEvent[],
  options: { outbox: boolean },
): Promise<StoredEvent[]> {
  await ctx.ready();
  const unique = [...new Map(events.map((event) => [event.id, event])).values()];
  if (unique.length === 0) return [];
  const known = await knownEventIds(
    ctx,
    unique.map((event) => event.id),
  );
  const fresh = unique.filter((event) => !known.has(event.id));
  if (fresh.length === 0) return [];

  const { db, t } = ctx;
  const nowIso = new Date(ctx.now()).toISOString();

  // The subject and purpose pairs whose grant may change.
  const pairs = new Map<string, { subject: string; purpose: string; events: StoredEvent[] }>();
  for (const event of fresh) {
    if (!isGrantEvent(event)) continue;
    const key = `${event.subject}\n${event.purpose}`;
    const pair = pairs.get(key) ?? { subject: event.subject, purpose: event.purpose, events: [] };
    pair.events.push(event);
    pairs.set(key, pair);
  }

  const statements: D1PreparedStatement[] = [];
  for (const group of chunks([...pairs.values()], 40)) {
    const reads = await db.batch<{ body?: string; event?: string }>(
      group.flatMap((pair) => [
        db
          .prepare(
            `SELECT body FROM ${t.events}
             WHERE subject = ? AND purpose = ? AND type IN ${GRANT_TYPES}`,
          )
          .bind(pair.subject, pair.purpose),
        db
          .prepare(`SELECT event FROM ${t.grants} WHERE subject = ? AND purpose = ?`)
          .bind(pair.subject, pair.purpose),
      ]),
    );
    group.forEach((pair, index) => {
      const stored = (reads[index * 2]?.results ?? []).map(
        (row) => JSON.parse(row.body as string) as StoredEvent,
      );
      const previous = reads[index * 2 + 1]?.results[0]?.event;
      const grant = decide([...stored, ...pair.events], ctx.skewWindowMs);
      if (!grant || grant.event === previous) return;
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
      if (grant.state !== "granted") {
        // The purpose ended for the subject: data stored only for it has to go (C6).
        statements.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO ${t.deletions} (subject, purpose, event, reason, created_at)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .bind(pair.subject, pair.purpose, grant.event, grant.state, nowIso),
        );
      }
    });
  }

  for (const event of fresh) {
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
    if (options.outbox) {
      statements.push(
        db
          .prepare(`INSERT OR IGNORE INTO ${t.outbox} (id, subject, created_at) VALUES (?, ?, ?)`)
          .bind(event.id, event.subject, nowIso),
      );
    }
  }
  for (const subject of new Set(fresh.map((event) => event.subject))) {
    statements.push(
      db
        .prepare(
          `INSERT INTO ${t.dirty} (subject) VALUES (?)
           ON CONFLICT (subject) DO UPDATE SET seq = seq + 1`,
        )
        .bind(subject),
    );
  }
  await db.batch(statements);
  return fresh;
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
