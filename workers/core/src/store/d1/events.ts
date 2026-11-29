/**
 * The event log, grants and digests in D1 (architecture: `events`, `grants`, `digests`).
 *
 * An append reads a snapshot (the log's head, the events of the subjects involved, the members of
 * their buckets) in one batch, plans every row from it, and writes them in a second batch, which
 * D1 runs as one transaction. Entries get explicit, consecutive positions, so when another writer
 * appended in between, the insert collides on the position, the transaction rolls back and the
 * append is planned again from a fresh snapshot, after a short random wait. No lock is held
 * between the two batches. The same collision catches an event ID that another request stored in
 * the meantime: the fresh snapshot then shows it as a duplicate.
 *
 * Rows travel as one JSON parameter per statement (`json_each`), so a batch of 500 events costs
 * the same few statements as a batch of one.
 */
import { asHash, BUCKET_COUNT, hashString } from "@consentedge/schema";
import type { Hash, StoredEvent, SubjectDigest } from "@consentedge/schema";
import { and, asc, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import { bucketsOf, planAppend, type AppendPlan, type AppendSnapshot } from "../../events/plan.ts";
import { GENESIS, verifyEntries, type LogAnchor, type LogEntry } from "../../log/chain.ts";
import { digestBuckets, digests, events, grants } from "../schema.ts";
import type { EventStore } from "../store.ts";
import { StoreBusyError, type GrantRecord } from "../types.ts";
import { isUniqueViolation, statement, type Db } from "./db.ts";

/** How often an append is planned before it gives up because other writers keep getting in between. */
const MAX_ATTEMPTS = 24;

/** Waits a random time that grows with the attempt, so colliding writers spread out. */
function backoff(attempt: number): Promise<void> {
  const ceiling = Math.min(200, 4 * 2 ** Math.min(attempt, 6));
  return scheduler.wait(Math.random() * ceiling);
}

/** Most entries one `searchEvents` call returns. */
const MAX_SEARCH_LIMIT = 500;

/** Default number of entries one `verifyLog` call checks. */
const DEFAULT_VERIFY_LIMIT = 1000;

let emptyDigest: Promise<Hash> | undefined;
/** The digest of an empty bucket: the hash of the empty string (protocol §7). */
function emptyBucketDigest(): Promise<Hash> {
  emptyDigest ??= hashString("");
  return emptyDigest;
}

interface HeadRow {
  seq: number;
  entry_hash: string;
}
interface KnownRow {
  id: string;
  subject: string;
  type: string;
  purpose: string | null;
  occurred_at: string;
  revision: number | null;
}
interface MemberRow {
  bucket: number;
  subject: string;
  digest: string;
}

function toStored(row: { id: string; body: string }): StoredEvent {
  return { ...(JSON.parse(row.body) as object), id: row.id } as StoredEvent;
}

async function readSnapshot(
  db: Db,
  app: string,
  subjects: readonly string[],
  buckets: readonly number[],
): Promise<AppendSnapshot> {
  const [headResult, knownResult, memberResult] = await db.$client.batch([
    statement(db, "SELECT seq, entry_hash FROM events ORDER BY seq DESC LIMIT 1"),
    statement(
      db,
      `SELECT id, subject, type, purpose, occurred_at, body ->> 'revision' AS revision
       FROM events WHERE app = ? AND subject IN (SELECT value FROM json_each(?))`,
      app,
      JSON.stringify(subjects),
    ),
    statement(
      db,
      `SELECT bucket, subject, digest
       FROM digests WHERE app = ? AND bucket IN (SELECT value FROM json_each(?))`,
      app,
      JSON.stringify(buckets),
    ),
  ]);
  const headRows = (headResult?.results ?? []) as HeadRow[];
  const knownRows = (knownResult?.results ?? []) as KnownRow[];
  const memberRows = (memberResult?.results ?? []) as MemberRow[];
  const head = headRows[0];
  const members = new Map<number, Map<string, Hash>>();
  for (const row of memberRows) {
    let bucket = members.get(row.bucket);
    if (!bucket) {
      bucket = new Map();
      members.set(row.bucket, bucket);
    }
    bucket.set(row.subject, row.digest as Hash);
  }
  return {
    head: head ? { seq: head.seq, hash: head.entry_hash as Hash } : GENESIS,
    events: knownRows.map((row) => ({
      id: row.id as Hash,
      subject: row.subject,
      type: row.type as StoredEvent["type"],
      purpose: row.purpose,
      occurredAt: row.occurred_at,
      revision: row.revision,
    })),
    buckets: members,
  };
}

async function writePlan(db: Db, app: string, plan: AppendPlan, now: string): Promise<void> {
  await db.$client.batch([
    statement(
      db,
      `INSERT INTO events (seq, id, app, subject, type, purpose, document, request, occurred_at,
                           received_at, body, prev_hash, entry_hash)
       SELECT value ->> 'seq', value ->> 'id', value ->> 'app', value ->> 'subject',
              value ->> 'type', value ->> 'purpose', value ->> 'document', value ->> 'request',
              value ->> 'occurredAt', value ->> 'receivedAt', value ->> 'body',
              value ->> 'prevHash', value ->> 'entryHash'
       FROM json_each(?)`,
      JSON.stringify(plan.events),
    ),
    statement(
      db,
      `INSERT INTO grants (app, subject, purpose, state, revision, event, occurred_at, updated_at)
       SELECT ?, value ->> 'subject', value ->> 'purpose', value ->> 'state',
              value ->> 'revision', value ->> 'event', value ->> 'occurredAt', ?
       FROM json_each(?) WHERE true
       ON CONFLICT (app, subject, purpose) DO UPDATE SET
         state = excluded.state, revision = excluded.revision, event = excluded.event,
         occurred_at = excluded.occurred_at, updated_at = excluded.updated_at`,
      app,
      now,
      JSON.stringify(plan.grants),
    ),
    statement(
      db,
      `INSERT INTO digests (app, bucket, subject, digest, events, updated_at)
       SELECT ?, value ->> 'bucket', value ->> 'subject', value ->> 'digest',
              value ->> 'events', ?
       FROM json_each(?) WHERE true
       ON CONFLICT (app, bucket, subject) DO UPDATE SET
         digest = excluded.digest, events = excluded.events, updated_at = excluded.updated_at`,
      app,
      now,
      JSON.stringify(plan.digests),
    ),
    statement(
      db,
      `INSERT INTO digest_buckets (app, bucket, digest, subjects, updated_at)
       SELECT ?, value ->> 'bucket', value ->> 'digest', value ->> 'subjects', ?
       FROM json_each(?) WHERE true
       ON CONFLICT (app, bucket) DO UPDATE SET
         digest = excluded.digest, subjects = excluded.subjects,
         updated_at = excluded.updated_at`,
      app,
      now,
      JSON.stringify(plan.buckets),
    ),
  ]);
}

function toEntry(row: typeof events.$inferSelect): LogEntry {
  return {
    seq: row.seq,
    event: row.id as Hash,
    app: row.app,
    receivedAt: row.receivedAt,
    body: row.body,
    prev: row.prevHash as Hash,
    hash: row.entryHash as Hash,
    columns: {
      subject: row.subject,
      type: row.type,
      purpose: row.purpose,
      document: row.document,
      request: row.request,
      occurredAt: row.occurredAt,
    },
  };
}

/** The event part of the store on D1. */
export function eventStore(db: Db): EventStore {
  async function logHead(): Promise<LogAnchor> {
    const row = await db
      .select({ seq: events.seq, hash: events.entryHash })
      .from(events)
      .orderBy(sql`${events.seq} DESC`)
      .limit(1)
      .get();
    return row ? { seq: row.seq, hash: row.hash as Hash } : GENESIS;
  }

  return {
    async appendEvents(app, submitted, options) {
      const subjectBuckets = await bucketsOf(submitted.map((event) => event.subject));
      const subjects = [...subjectBuckets.keys()];
      const buckets = [...new Set(subjectBuckets.values())];
      for (let attempt = 1; ; attempt++) {
        const snapshot = await readSnapshot(db, app, subjects, buckets);
        const plan = await planAppend(app, submitted, snapshot, options);
        if (plan.events.length === 0) {
          return { outcomes: plan.outcomes, head: plan.head, attempts: attempt };
        }
        try {
          await writePlan(db, app, plan, options.receivedAt);
          return { outcomes: plan.outcomes, head: plan.head, attempts: attempt };
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          if (attempt >= MAX_ATTEMPTS) throw new StoreBusyError();
          await backoff(attempt);
        }
      }
    },

    async subjectEvents(app, subject) {
      const rows = await db
        .select({ id: events.id, body: events.body })
        .from(events)
        .where(and(eq(events.app, app), eq(events.subject, subject)))
        .orderBy(asc(events.occurredAt), asc(events.id))
        .all();
      return rows.map(toStored);
    },

    async subjectDocumentEvents(app, subject) {
      const rows = await db
        .select({ id: events.id, body: events.body })
        .from(events)
        .where(
          and(
            eq(events.app, app),
            eq(events.subject, subject),
            inArray(events.type, ["accepted", "notice_shown"]),
          ),
        )
        .orderBy(asc(events.occurredAt), asc(events.id))
        .all();
      return rows.map(toStored);
    },

    async subjectDigest(app, subject) {
      const bucket = (await bucketsOf([subject])).get(subject) ?? 0;
      const row = await db
        .select({ digest: digests.digest })
        .from(digests)
        .where(and(eq(digests.app, app), eq(digests.bucket, bucket), eq(digests.subject, subject)))
        .get();
      return row ? asHash(row.digest) : null;
    },

    async getGrants(app, subject) {
      const rows = await db
        .select()
        .from(grants)
        .where(and(eq(grants.app, app), eq(grants.subject, subject)))
        .orderBy(asc(grants.purpose))
        .all();
      return rows.map((row): GrantRecord => ({
        subject: row.subject,
        purpose: row.purpose,
        state: row.state as GrantRecord["state"],
        revision: row.revision,
        event: row.event as Hash,
        occurredAt: row.occurredAt,
      }));
    },

    async bucketDigests(app) {
      const rows = await db
        .select({ bucket: digestBuckets.bucket, digest: digestBuckets.digest })
        .from(digestBuckets)
        .where(eq(digestBuckets.app, app))
        .all();
      const result = Array.from<Hash>({ length: BUCKET_COUNT }).fill(await emptyBucketDigest());
      for (const row of rows) result[row.bucket] = row.digest as Hash;
      return result;
    },

    async bucket(app, bucket) {
      const [bucketRows, subjectRows] = await db.batch([
        db
          .select({ digest: digestBuckets.digest })
          .from(digestBuckets)
          .where(and(eq(digestBuckets.app, app), eq(digestBuckets.bucket, bucket))),
        db
          .select({ subject: digests.subject, digest: digests.digest })
          .from(digests)
          .where(and(eq(digests.app, app), eq(digests.bucket, bucket)))
          .orderBy(asc(digests.subject)),
      ]);
      return {
        digest: (bucketRows[0]?.digest as Hash | undefined) ?? (await emptyBucketDigest()),
        subjects: subjectRows as SubjectDigest[],
      };
    },

    logHead,

    async verifyLog(options = {}) {
      const after = options.after ?? 0;
      const limit = options.limit ?? DEFAULT_VERIFY_LIMIT;
      let anchor = GENESIS;
      if (after > 0) {
        const row = await db
          .select({ seq: events.seq, hash: events.entryHash })
          .from(events)
          .where(eq(events.seq, after))
          .get();
        if (!row) return { ok: false, checked: 0, seq: after, fault: "gap" };
        anchor = { seq: row.seq, hash: row.hash as Hash };
      }
      const rows = await db
        .select()
        .from(events)
        .where(sql`${events.seq} > ${after}`)
        .orderBy(asc(events.seq))
        .limit(limit)
        .all();
      const result = await verifyEntries(rows.map(toEntry), anchor);
      return result.ok ? { ...result, complete: rows.length < limit } : result;
    },

    async searchEvents(search = {}) {
      const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, search.limit ?? 100));
      const rows = await db
        .select()
        .from(events)
        .where(
          and(
            gt(events.seq, search.after ?? 0),
            search.app === undefined ? undefined : eq(events.app, search.app),
            search.subject === undefined ? undefined : eq(events.subject, search.subject),
            search.purpose === undefined ? undefined : eq(events.purpose, search.purpose),
            search.type === undefined ? undefined : eq(events.type, search.type),
            search.from === undefined ? undefined : gte(events.occurredAt, search.from),
            search.to === undefined ? undefined : lt(events.occurredAt, search.to),
          ),
        )
        .orderBy(asc(events.seq))
        .limit(limit + 1)
        .all();
      const page = rows.slice(0, limit);
      return {
        entries: page.map((row) => ({
          seq: row.seq,
          app: row.app,
          receivedAt: row.receivedAt,
          event: toStored(row),
        })),
        next: rows.length > limit ? (page.at(-1)?.seq ?? null) : null,
      };
    },

    async logEntries(after, receivedBefore, limit) {
      const rows = await db
        .select()
        .from(events)
        .where(gt(events.seq, after))
        .orderBy(asc(events.seq))
        .limit(limit)
        .all();
      const newer = rows.findIndex((row) => row.receivedAt >= receivedBefore);
      return (newer === -1 ? rows : rows.slice(0, newer)).map(toEntry);
    },

    async entryHash(seq) {
      const row = await db
        .select({ hash: events.entryHash })
        .from(events)
        .where(eq(events.seq, seq))
        .get();
      return row ? (row.hash as Hash) : null;
    },
  };
}
