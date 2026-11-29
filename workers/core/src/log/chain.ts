/**
 * Core's hash-chained log (protocol §7: "each stored entry includes the hash of the previous one.
 * This is for tamper evidence, not for sync"). Pure functions; the store keeps the entries.
 */
import { canonicalize, hashCanonical, hashString, PROTOCOL_VERSION } from "@consentedge/schema";
import type { Hash, Timestamp } from "@consentedge/schema";

/** The `prev` of the first entry: there is no entry before it. */
export const GENESIS_HASH = `sha256:${"0".repeat(64)}` as Hash;

/** What an entry hash covers, apart from the previous entry's hash. */
export interface EntryContent {
  /** Position in the log, starting at 1. */
  seq: number;
  /** The event ID, which is itself the hash of the event's content. */
  event: Hash;
  /** The app that submitted the event. */
  app: string;
  /** When core stored the entry. */
  receivedAt: Timestamp;
}

/** A stored log entry as far as verification needs it. */
export interface LogEntry extends EntryContent {
  /** The event without `id`, as the JSON text that was stored. */
  body: string;
  /** Entry hash of the entry before this one. */
  prev: Hash;
  /** This entry's hash. */
  hash: Hash;
  /**
   * The columns the store keeps beside the body to find events by: grants, digests and searches
   * read these, not the body, so verification compares them with it.
   */
  columns?: EntryColumns;
}

/** What the store copies out of an event to index it. `null` where the event has no such member. */
export interface EntryColumns {
  subject: string;
  type: string;
  purpose: string | null;
  document: string | null;
  request: string | null;
  occurredAt: string;
}

/** True when the indexed columns say what the stored event says. */
export function columnsMatch(body: string, columns: EntryColumns): boolean {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return false;
  }
  return (
    event["subject"] === columns.subject &&
    event["type"] === columns.type &&
    (event["purpose"] ?? null) === columns.purpose &&
    (event["document"] ?? null) === columns.document &&
    (event["request"] ?? null) === columns.request &&
    event["occurredAt"] === columns.occurredAt
  );
}

/**
 * The hash of a log entry: SHA-256 over the canonical form of
 * `{ v, seq, prev, event, app, receivedAt }`. Changing a stored event, its position or its time of
 * receipt, or removing an entry in the middle, changes every later entry hash.
 */
export async function entryHash(content: EntryContent, prev: Hash): Promise<Hash> {
  return hashCanonical({
    v: PROTOCOL_VERSION,
    seq: content.seq,
    prev,
    event: content.event,
    app: content.app,
    receivedAt: content.receivedAt,
  });
}

/** The stored form of an event's content: its canonical JSON, so the event ID is its hash. */
export function eventBody(event: object): string {
  const { id: _id, ...content } = event as { id?: unknown };
  return canonicalize(content);
}

/** Why a log entry failed verification. */
export const LOG_FAULTS = [
  /** The position does not follow the previous entry's. */
  "gap",
  /** The entry does not carry the previous entry's hash. */
  "broken_link",
  /** The stored event does not hash to its ID. */
  "event_id_mismatch",
  /** The entry's hash is not the hash of its content. */
  "entry_hash_mismatch",
  /** A column the store indexes the event by differs from the stored event. */
  "column_mismatch",
] as const;
/** One of {@link LOG_FAULTS}. */
export type LogFault = (typeof LOG_FAULTS)[number];

/** Where verification of a run of entries starts: the entry before the first one. */
export interface LogAnchor {
  seq: number;
  hash: Hash;
}

/** The start of the log. */
export const GENESIS: LogAnchor = { seq: 0, hash: GENESIS_HASH };

/** Result of {@link verifyEntries}. */
export type EntriesVerification =
  | { ok: true; checked: number; head: LogAnchor }
  | { ok: false; checked: number; seq: number; fault: LogFault };

/**
 * Verifies a run of consecutive entries against the entry before it. Checks, for each entry, that
 * its position follows, that it names the previous entry's hash, that the stored event hashes to
 * its ID, that the entry hash is right and, where the entry carries them, that the indexed
 * columns agree with the event. Stops at the first fault.
 */
export async function verifyEntries(
  entries: readonly LogEntry[],
  anchor: LogAnchor = GENESIS,
): Promise<EntriesVerification> {
  let head = anchor;
  let checked = 0;
  for (const entry of entries) {
    const fail = (fault: LogFault): EntriesVerification => ({
      ok: false,
      checked,
      seq: entry.seq,
      fault,
    });
    if (entry.seq !== head.seq + 1) return fail("gap");
    if (entry.prev !== head.hash) return fail("broken_link");
    if ((await hashString(entry.body)) !== entry.event) return fail("event_id_mismatch");
    if ((await entryHash(entry, entry.prev)) !== entry.hash) return fail("entry_hash_mismatch");
    if (entry.columns && !columnsMatch(entry.body, entry.columns)) return fail("column_mismatch");
    head = { seq: entry.seq, hash: entry.hash };
    checked += 1;
  }
  return { ok: true, checked, head };
}
