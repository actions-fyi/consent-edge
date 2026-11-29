/**
 * The archive of old events (architecture: "R2: archive of old events"; "Old events move to R2
 * before [the 10 GB limit] matters").
 *
 * What this does: it writes sealed stretches of the hash-chained log to the archive bucket, each
 * verified before it is written, and records for each stretch the entry hash before it and at its
 * end. Those anchors make the archived part of the log verifiable on its own and against the live
 * log: rewriting or cutting archived entries in the database shows.
 *
 * What it does not do: it does not delete the archived rows from the database. Sync
 * (`GET /v1/subjects/{subject}/events`), the idempotency of `POST /v1/events` and the
 * recomputation of grants and digests on every append all read a subject's complete events from
 * the database. Removing rows soundly needs those three to read archived events too; that is not
 * built. Until then the archive is a verified copy, not a move.
 */
import { hashString, toTimestamp } from "@consentedge/schema";
import type { Hash } from "@consentedge/schema";
import { GENESIS, verifyEntries, type LogEntry } from "../log/chain.ts";
import type { ArchiveSegment, Store } from "../store/index.ts";
import type { ArchiveCheck, ArchiveFault } from "./types.ts";

export type { ArchiveCheck, ArchiveFault } from "./types.ts";

/** Entries per archive object. */
export const SEGMENT_SIZE = 1000;

/** A stretch shorter than a full segment is archived once its oldest entry is this much past due. */
const PARTIAL_AFTER_MS = 24 * 60 * 60 * 1000;

/** Most segments one run writes, to bound the work of a scheduled invocation. */
const MAX_SEGMENTS_PER_RUN = 5;

/** What archiving needs. */
export interface ArchiveContext {
  store: Store;
  bucket: R2Bucket;
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** Entries received more than this many days ago are archived. 0 switches archiving off. */
  afterDays: number;
  /** Entries per object. Defaults to {@link SEGMENT_SIZE}. */
  segmentSize?: number;
}

function pad(seq: number): string {
  return String(seq).padStart(12, "0");
}

/** The object key of a segment: fixed-width positions, so keys sort in log order. */
export function segmentKey(fromSeq: number, toSeq: number): string {
  return `log/v0/${pad(fromSeq)}-${pad(toSeq)}.ndjson`;
}

/** A segment's object body: one log entry per line, as JSON. */
export function segmentBody(entries: readonly LogEntry[]): string {
  // The indexed columns repeat what the body says; the archive keeps the entry itself.
  return entries.map((entry) => `${JSON.stringify({ ...entry, columns: undefined })}\n`).join("");
}

/** Reads a segment's object body back into entries. */
export function parseSegment(body: string): LogEntry[] {
  return body
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as LogEntry);
}

/**
 * Archives the entries that are old enough and not archived yet, continuing after the last
 * segment. A full segment is written as soon as it is due; a shorter one only after a day, so a
 * steady trickle does not produce an object per run. Each stretch is verified first: a stretch
 * that does not verify is not archived, and the run stops there. Returns the segments written.
 */
export async function archiveOldEvents(context: ArchiveContext): Promise<ArchiveSegment[]> {
  if (context.afterDays <= 0) return [];
  const size = context.segmentSize ?? SEGMENT_SIZE;
  const cutoffMs = context.now - context.afterDays * 24 * 60 * 60 * 1000;
  const cutoff = toTimestamp(cutoffMs);
  const last = (await context.store.listArchiveSegments()).at(-1);
  let anchor = last ? { seq: last.toSeq, hash: last.headHash } : GENESIS;
  const written: ArchiveSegment[] = [];
  while (written.length < MAX_SEGMENTS_PER_RUN) {
    const entries = await context.store.logEntries(anchor.seq, cutoff, size);
    const first = entries[0];
    const tail = entries.at(-1);
    if (!first || !tail) break;
    const overdue = Date.parse(first.receivedAt) < cutoffMs - PARTIAL_AFTER_MS;
    if (entries.length < size && !overdue) break;
    const verification = await verifyEntries(entries, anchor);
    if (!verification.ok) break;
    const body = segmentBody(entries);
    const segment: ArchiveSegment = {
      fromSeq: first.seq,
      toSeq: tail.seq,
      prevHash: anchor.hash,
      headHash: tail.hash,
      objectKey: segmentKey(first.seq, tail.seq),
      objectHash: await hashString(body),
      archivedAt: toTimestamp(context.now),
    };
    await context.bucket.put(segment.objectKey, body, {
      httpMetadata: { contentType: "application/x-ndjson" },
      customMetadata: { prevHash: segment.prevHash, headHash: segment.headHash },
    });
    await context.store.addArchiveSegment(segment);
    written.push(segment);
    anchor = { seq: segment.toSeq, hash: segment.headHash };
  }
  return written;
}

/**
 * Checks the archive index against the live log: the segments follow one another from the start
 * of the log, and where the database still has the entry at a segment's end, it carries the hash
 * the segment recorded. With `deep`, each object is also read, its bytes hashed and its entries
 * verified as a chain. The index is the anchor here: a log that was rewritten or cut within the
 * archived stretch no longer matches it.
 */
export async function checkArchive(
  store: Store,
  bucket: R2Bucket,
  deep = false,
): Promise<ArchiveCheck> {
  const segments = await store.listArchiveSegments();
  const result = (fault?: ArchiveCheck["fault"]): ArchiveCheck => ({
    segments: segments.length,
    archivedUpTo: segments.at(-1)?.toSeq ?? 0,
    ok: fault === undefined,
    ...(fault === undefined ? {} : { fault }),
    deep,
  });
  let anchor: { seq: number; hash: Hash } = GENESIS;
  for (const segment of segments) {
    const fail = (fault: ArchiveFault): ArchiveCheck => result({ fromSeq: segment.fromSeq, fault });
    if (segment.fromSeq !== anchor.seq + 1 || segment.prevHash !== anchor.hash) return fail("gap");
    if ((await store.entryHash(segment.toSeq)) !== segment.headHash) return fail("log_mismatch");
    if (deep) {
      const object = await bucket.get(segment.objectKey);
      if (!object) return fail("object_missing");
      const body = await object.text();
      if ((await hashString(body)) !== segment.objectHash) return fail("object_changed");
      const verified = await verifyEntries(parseSegment(body), anchor);
      if (!verified.ok || verified.head.hash !== segment.headHash) return fail("chain_broken");
    }
    anchor = { seq: segment.toSeq, hash: segment.headHash };
  }
  return result();
}
