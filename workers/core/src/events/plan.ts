/**
 * Planning an append to the log (protocol §6, §7): given what the store holds for the subjects
 * and buckets a batch touches, computes every row to write. Pure, so any storage adapter can use
 * it; the adapter's job is to read the snapshot and write the plan in one transaction.
 */
import {
  bucketDigest,
  bucketOf,
  computeGrant,
  isGrantEvent,
  subjectDigest,
} from "@consentedge/schema";
import type { Hash, StoredEvent, Timestamp } from "@consentedge/schema";
import { entryHash, eventBody, type LogAnchor } from "../log/chain.ts";

/** What is known of an event that is already stored: enough for digests and grants. */
export interface KnownEvent {
  id: Hash;
  subject: string;
  type: StoredEvent["type"];
  purpose: string | null;
  occurredAt: Timestamp;
  /** The revision a purpose-level event names; null for other events. */
  revision: number | null;
}

/** The state an append is planned against. All of it must come from one consistent read. */
export interface AppendSnapshot {
  /** The last entry of the log. */
  head: LogAnchor;
  /** Every stored event of the subjects the batch names (for this app). */
  events: readonly KnownEvent[];
  /** Subject digests of the buckets those subjects fall into, per bucket (for this app). */
  buckets: ReadonlyMap<number, ReadonlyMap<string, Hash>>;
}

/** A row of the `events` table to insert. */
export interface EventRow {
  seq: number;
  id: Hash;
  app: string;
  subject: string;
  type: string;
  purpose: string | null;
  document: string | null;
  request: string | null;
  occurredAt: Timestamp;
  receivedAt: Timestamp;
  body: string;
  prevHash: Hash;
  entryHash: Hash;
}

/** A row of the `grants` table to insert or replace. */
export interface GrantRow {
  subject: string;
  purpose: string;
  state: "granted" | "withdrawn" | "objected";
  revision: number;
  event: Hash;
  occurredAt: Timestamp;
}

/** A row of the `digests` table to insert or replace. */
export interface DigestRow {
  bucket: number;
  subject: string;
  digest: Hash;
  events: number;
}

/** A row of the `digest_buckets` table to insert or replace. */
export interface BucketRow {
  bucket: number;
  digest: Hash;
  subjects: number;
}

/** Everything one append writes. */
export interface AppendPlan {
  /** Outcome per submitted event, in order. `duplicate`: already stored, or repeated in the batch. */
  outcomes: ("stored" | "duplicate")[];
  events: EventRow[];
  grants: GrantRow[];
  digests: DigestRow[];
  buckets: BucketRow[];
  /** The log's last entry after the append. */
  head: LogAnchor;
}

/** The bucket of each distinct subject (protocol §7). */
export async function bucketsOf(subjects: Iterable<string>): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  for (const subject of new Set(subjects)) result.set(subject, await bucketOf(subject));
  return result;
}

function member<K extends string>(event: StoredEvent, key: K): string | null {
  const value = (event as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

function known(event: StoredEvent): KnownEvent {
  return {
    id: event.id,
    subject: event.subject,
    type: event.type,
    purpose: member(event, "purpose"),
    occurredAt: event.occurredAt,
    revision: isGrantEvent(event) ? event.revision : null,
  };
}

/**
 * Plans the append of `submitted` (events with their IDs, all of one app) to the log.
 *
 * - An event whose ID the snapshot already holds, or that occurs earlier in the batch, is a
 *   `duplicate` and writes nothing (idempotency by event ID, protocol §7).
 * - Each new event becomes the next log entry, chained to the one before (protocol §7).
 * - For each subject that gained an event: its digest, and the digest of its bucket (protocol §7).
 * - For each subject and purpose that gained a `granted`, `withdrawn` or `objected` event: the
 *   grant, computed from all of the pair's events (protocol §6, State). The stored state is the
 *   deciding event's type; whether a grant is for the current revision is decided on reading.
 */
export async function planAppend(
  app: string,
  submitted: readonly StoredEvent[],
  snapshot: AppendSnapshot,
  options: { receivedAt: Timestamp; skewWindowMs: number },
): Promise<AppendPlan> {
  const bySubject = new Map<string, Map<Hash, KnownEvent>>();
  const eventsOf = (subject: string): Map<Hash, KnownEvent> => {
    let events = bySubject.get(subject);
    if (!events) {
      events = new Map();
      bySubject.set(subject, events);
    }
    return events;
  };
  for (const event of snapshot.events) eventsOf(event.subject).set(event.id, event);

  const outcomes: AppendPlan["outcomes"] = [];
  const rows: EventRow[] = [];
  const touchedSubjects = new Set<string>();
  const touchedPairs = new Map<string, { subject: string; purpose: string }>();
  let head = snapshot.head;

  for (const event of submitted) {
    const events = eventsOf(event.subject);
    if (events.has(event.id)) {
      outcomes.push("duplicate");
      continue;
    }
    const entry = { seq: head.seq + 1, event: event.id, app, receivedAt: options.receivedAt };
    const hash = await entryHash(entry, head.hash);
    rows.push({
      seq: entry.seq,
      id: event.id,
      app,
      subject: event.subject,
      type: event.type,
      purpose: member(event, "purpose"),
      document: member(event, "document"),
      request: member(event, "request"),
      occurredAt: event.occurredAt,
      receivedAt: options.receivedAt,
      body: eventBody(event),
      prevHash: head.hash,
      entryHash: hash,
    });
    head = { seq: entry.seq, hash };
    events.set(event.id, known(event));
    outcomes.push("stored");
    touchedSubjects.add(event.subject);
    if (isGrantEvent(event)) {
      touchedPairs.set(`${event.subject}\n${event.purpose}`, {
        subject: event.subject,
        purpose: event.purpose,
      });
    }
  }

  const grants: GrantRow[] = [];
  for (const { subject, purpose } of touchedPairs.values()) {
    const pairEvents = [...eventsOf(subject).values()].filter(
      (event) => event.purpose === purpose && event.revision !== null,
    );
    // Only id, type, occurredAt and revision are read. No revision is "current" here, so a
    // deciding grant comes back as `outdated`; it is stored as `granted` with its revision.
    const grant = computeGrant(pairEvents as unknown as StoredEvent[], {
      currentRevision: 0,
      skewWindowMs: options.skewWindowMs,
    });
    if (grant.state === "none" || !grant.event || !grant.occurredAt || !grant.revision) continue;
    grants.push({
      subject,
      purpose,
      state: grant.state === "outdated" ? "granted" : grant.state,
      revision: grant.revision,
      event: grant.event,
      occurredAt: grant.occurredAt,
    });
  }

  const subjectBuckets = await bucketsOf(touchedSubjects);
  const digests: DigestRow[] = [];
  const members = new Map<number, Map<string, Hash>>();
  for (const subject of touchedSubjects) {
    const bucket = subjectBuckets.get(subject) ?? 0;
    const ids = [...eventsOf(subject).keys()];
    const digest = await subjectDigest(ids);
    digests.push({ bucket, subject, digest, events: ids.length });
    let bucketMembers = members.get(bucket);
    if (!bucketMembers) {
      bucketMembers = new Map(snapshot.buckets.get(bucket));
      members.set(bucket, bucketMembers);
    }
    bucketMembers.set(subject, digest);
  }
  const buckets: BucketRow[] = [];
  for (const [bucket, bucketMembers] of members) {
    const pairs = [...bucketMembers].map(([subject, digest]) => ({ subject, digest }));
    buckets.push({ bucket, digest: await bucketDigest(pairs), subjects: pairs.length });
  }

  return { outcomes, events: rows, grants, digests, buckets, head };
}
