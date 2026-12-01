/**
 * The app's copy of its parties' events (protocol §7). State is computed from the events when it
 * is asked for; nothing derived is stored.
 */
import { computeGrant, type Hash, type StoredEvent, type SubjectId } from "@consentedge/schema";
import type { Instance } from "../instance.ts";

const CHUNK = 80;

/** Splits a list into runs of at most `size`. */
export function chunks<T>(values: readonly T[], size: number = CHUNK): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** Statement that marks a subject's digest as out of date. */
export function dirtyStatement(inst: Instance, subject: SubjectId): D1PreparedStatement {
  return inst.db
    .prepare(
      `INSERT INTO ${inst.t.dirty} (subject) VALUES (?)
       ON CONFLICT (subject) DO UPDATE SET seq = seq + 1`,
    )
    .bind(subject);
}

/** Of the given event IDs, those the local table already holds. */
export async function knownEventIds(inst: Instance, ids: readonly Hash[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const chunk of chunks(ids)) {
    const { results } = await inst.db
      .prepare(`SELECT id FROM ${inst.t.events} WHERE id IN (${placeholders(chunk.length)})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const row of results) known.add(row.id);
  }
  return known;
}

/** All events the app holds for a subject, ordered by `occurredAt`, then `id`. */
export async function subjectEvents(inst: Instance, subject: SubjectId): Promise<StoredEvent[]> {
  await inst.ready();
  const { results } = await inst.db
    .prepare(`SELECT body FROM ${inst.t.events} WHERE subject = ? ORDER BY occurred_at, id`)
    .bind(subject)
    .all<{ body: string }>();
  return results.map((row) => JSON.parse(row.body) as StoredEvent);
}

/** Events by ID, in no particular order. Unknown IDs are left out. */
export async function eventsById(inst: Instance, ids: readonly Hash[]): Promise<StoredEvent[]> {
  const events: StoredEvent[] = [];
  for (const chunk of chunks(ids)) {
    const { results } = await inst.db
      .prepare(`SELECT body FROM ${inst.t.events} WHERE id IN (${placeholders(chunk.length)})`)
      .bind(...chunk)
      .all<{ body: string }>();
    for (const row of results) events.push(JSON.parse(row.body) as StoredEvent);
  }
  return events;
}

/** The declarations for which a record ends a consent: it withdraws or declines them. */
function endedBy(event: StoredEvent): readonly string[] {
  if (event.type === "withdrawn") return event.declarations;
  if (event.type === "consent") {
    return Object.keys(event.offered).filter((id) => !event.granted.includes(id));
  }
  return event.type === "merged" ? (event.answered?.declined ?? []) : [];
}

/** True when one of the records allows the declaration: a consent ended only if there was one. */
function everAllowed(events: readonly StoredEvent[], declaration: string): boolean {
  return events.some(
    (event) =>
      (event.type === "consent" && event.granted.includes(declaration)) ||
      (event.type === "merged" && Object.hasOwn(event.carried, declaration)),
  );
}

/**
 * Writes a deletion order for every declaration whose consent the new events end and that still
 * reads so over all of the subject's events (protocol §7, "Holdings and deletion"): it reads
 * `withdrawn`, or it reads `declined` after it was allowed once (a later decline). An end that a
 * later consent already superseded owes nothing.
 */
async function orderDeletions(inst: Instance, fresh: readonly StoredEvent[]): Promise<void> {
  const withdrawn = new Map<SubjectId, Set<string>>();
  for (const event of fresh) {
    const ended = endedBy(event);
    if (ended.length === 0) continue;
    const ids = withdrawn.get(event.subject) ?? new Set<string>();
    for (const declaration of ended) ids.add(declaration);
    withdrawn.set(event.subject, ids);
  }
  const createdAt = new Date(inst.now()).toISOString();
  for (const [subject, declarations] of withdrawn) {
    const events = await subjectEvents(inst, subject);
    const statements: D1PreparedStatement[] = [];
    for (const declaration of declarations) {
      // Revisions start at 1, so no grant is "current" here. An end reads the same anyway.
      const grant = computeGrant(events, { declaration, currentRevision: 0 });
      const ended =
        grant.state === "withdrawn" ||
        (grant.state === "declined" && everAllowed(events, declaration));
      if (!ended || !grant.event) continue;
      statements.push(
        inst.db
          .prepare(
            `INSERT OR IGNORE INTO ${inst.t.deletions} (subject, declaration, event, created_at)
             VALUES (?, ?, ?, ?)`,
          )
          .bind(subject, declaration, grant.event, createdAt),
      );
    }
    if (statements.length > 0) await inst.db.batch(statements);
  }
}

/**
 * Stores events that are new to the app, in one batch: the events, the digest markers and, with
 * `outbox`, the outbox entries. Events already stored are skipped. Then a deletion order is
 * written for every declaration the new events withdraw. Returns the events that were new.
 *
 * The caller has validated the events and their IDs.
 */
export async function applyEvents(
  inst: Instance,
  events: readonly StoredEvent[],
  options: { outbox: boolean },
): Promise<StoredEvent[]> {
  await inst.ready();
  const unique = [...new Map(events.map((event) => [event.id, event])).values()];
  if (unique.length === 0) return [];
  const known = await knownEventIds(
    inst,
    unique.map((event) => event.id),
  );
  const fresh = unique.filter((event) => !known.has(event.id));
  if (fresh.length === 0) return [];
  const { db, t } = inst;
  const createdAt = new Date(inst.now()).toISOString();
  const statements: D1PreparedStatement[] = [];
  for (const event of fresh) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO ${t.events} (id, subject, type, occurred_at, body)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(event.id, event.subject, event.type, event.occurredAt, JSON.stringify(event)),
    );
    if (options.outbox) {
      statements.push(
        db
          .prepare(`INSERT OR IGNORE INTO ${t.outbox} (id, subject, created_at) VALUES (?, ?, ?)`)
          .bind(event.id, event.subject, createdAt),
      );
    }
  }
  for (const subject of new Set(fresh.map((event) => event.subject))) {
    statements.push(dirtyStatement(inst, subject));
  }
  for (const batch of chunks(statements, 90)) await db.batch(batch);
  await orderDeletions(inst, fresh);
  return fresh;
}

/** Of the given event IDs, those the app holds but core refused for good. */
export async function rejectedEventIds(inst: Instance, ids: readonly Hash[]): Promise<Set<string>> {
  const rejected = new Set<string>();
  for (const chunk of chunks(ids)) {
    const { results } = await inst.db
      .prepare(
        `SELECT id FROM ${inst.t.outbox}
         WHERE status = 'rejected' AND id IN (${placeholders(chunk.length)})`,
      )
      .bind(...chunk)
      .all<{ id: string }>();
    for (const row of results) rejected.add(row.id);
  }
  return rejected;
}

/**
 * Takes the refusal mark off events that core turns out to hold: they are part of the synced set
 * again.
 */
export async function acceptEvents(inst: Instance, events: readonly StoredEvent[]): Promise<void> {
  if (events.length === 0) return;
  const statements = events.map((event) =>
    inst.db.prepare(`DELETE FROM ${inst.t.outbox} WHERE id = ?`).bind(event.id),
  );
  for (const subject of new Set(events.map((event) => event.subject))) {
    statements.push(dirtyStatement(inst, subject));
  }
  for (const batch of chunks(statements, 90)) await inst.db.batch(batch);
}
