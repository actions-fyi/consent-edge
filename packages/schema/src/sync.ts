/**
 * Synchronisation by deterministic hashing (protocol §9).
 *
 * All digests are SHA-256 over the UTF-8 bytes of a string built from ASCII parts, written
 * `sha256:<hex>`. PROTOCOL.md gives the exact byte layout and test vectors.
 */
import { hashString, sha256Bytes, type Hash } from "./hash.ts";
import type { SubjectId } from "./identifiers.ts";

/** Number of buckets (protocol §9). */
export const BUCKET_COUNT = 256;

/** A subject and the digest of its events. */
export interface SubjectDigest {
  subject: SubjectId;
  digest: Hash;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Digest of one subject's events (protocol §9: "the SHA-256 over the subject's event IDs, sorted
 * and concatenated").
 *
 * The IDs, each in its written form `sha256:<hex>` (71 ASCII characters), are deduplicated,
 * sorted in ascending code-unit order and concatenated without a separator. The digest is the
 * hash of that string.
 */
export async function subjectDigest(eventIds: Iterable<Hash>): Promise<Hash> {
  return hashString([...new Set(eventIds)].toSorted(compare).join(""));
}

/**
 * The bucket of a subject: the first byte of the SHA-256 of its ID as UTF-8, 0 to 255
 * (protocol §9).
 */
export async function bucketOf(subject: SubjectId): Promise<number> {
  const digest = await sha256Bytes(subject);
  return digest[0] ?? 0;
}

/**
 * Digest of one bucket (protocol §9: "the hash over its sorted `(subject, digest)` pairs").
 *
 * The pairs are sorted by subject in ascending code-unit order. Each pair contributes
 * `<subject> LF <digest> LF`. The digest is the hash of the concatenation; for an empty bucket,
 * the hash of the empty string. Throws a `TypeError` if a subject appears twice.
 */
export async function bucketDigest(pairs: Iterable<SubjectDigest>): Promise<Hash> {
  const sorted = [...pairs].toSorted((a, b) => compare(a.subject, b.subject));
  let text = "";
  let previous: string | undefined;
  for (const { subject, digest } of sorted) {
    if (subject === previous) throw new TypeError(`Subject appears twice in bucket: ${subject}`);
    previous = subject;
    text += `${subject}\n${digest}\n`;
  }
  return hashString(text);
}

/**
 * The root digest (protocol §9: "the hash over the bucket digests").
 *
 * Takes exactly 256 bucket digests in bucket order, 0 to 255. Their written forms are
 * concatenated without a separator and hashed. Throws a `RangeError` for any other count.
 */
export async function rootDigest(bucketDigests: readonly Hash[]): Promise<Hash> {
  if (bucketDigests.length !== BUCKET_COUNT) {
    throw new RangeError(`Expected ${BUCKET_COUNT} bucket digests, got ${bucketDigests.length}`);
  }
  return hashString(bucketDigests.join(""));
}

/** One side's complete digest tree, as computed by {@link computeSyncState}. */
export interface SyncState {
  root: Hash;
  /** The 256 bucket digests, in bucket order. */
  buckets: Hash[];
  /** The subjects of each bucket with their digests, sorted by subject. */
  subjects: SubjectDigest[][];
}

/**
 * Computes the whole digest tree from each subject's event IDs (protocol §9). Subjects without
 * events are left out: a subject exists for sync only through its events.
 */
export async function computeSyncState(
  eventIdsBySubject:
    | ReadonlyMap<SubjectId, Iterable<Hash>>
    | Readonly<Record<SubjectId, Iterable<Hash>>>,
): Promise<SyncState> {
  const entries: [SubjectId, Iterable<Hash>][] =
    eventIdsBySubject instanceof Map
      ? [...(eventIdsBySubject as ReadonlyMap<SubjectId, Iterable<Hash>>).entries()]
      : Object.entries(eventIdsBySubject as Record<SubjectId, Iterable<Hash>>);
  const unsorted: SubjectDigest[][] = Array.from({ length: BUCKET_COUNT }, () => []);
  for (const [subject, ids] of entries) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) continue;
    const bucket = unsorted[await bucketOf(subject)];
    bucket?.push({ subject, digest: await subjectDigest(unique) });
  }
  const subjects = unsorted.map((bucket) =>
    bucket.toSorted((a, b) => compare(a.subject, b.subject)),
  );
  const buckets = await Promise.all(subjects.map((bucket) => bucketDigest(bucket)));
  return { root: await rootDigest(buckets), buckets, subjects };
}

/**
 * Step 1 and 2 of the procedure (protocol §9: "compare roots; if they differ, compare buckets").
 * Returns the numbers of the buckets whose digests differ, ascending; empty when the roots are
 * equal. Each side passes what `GET /v1/sync/root` returns.
 */
export function diffBuckets(
  local: { root: Hash; buckets: readonly Hash[] },
  remote: { root: Hash; buckets: readonly Hash[] },
): number[] {
  if (local.root === remote.root) return [];
  const differing: number[] = [];
  for (let n = 0; n < BUCKET_COUNT; n++) {
    if (local.buckets[n] !== remote.buckets[n]) differing.push(n);
  }
  return differing;
}

/** A subject whose digests differ between the two sides. A side that lacks it has `undefined`. */
export interface SubjectDifference {
  subject: SubjectId;
  local: Hash | undefined;
  remote: Hash | undefined;
}

/**
 * Step 3 of the procedure: the subjects of one bucket whose digests differ, or that only one side
 * has, sorted by subject. Each side passes the subjects `GET /v1/sync/buckets/{n}` returns.
 */
export function diffSubjects(
  local: Iterable<SubjectDigest>,
  remote: Iterable<SubjectDigest>,
): SubjectDifference[] {
  const localBySubject = new Map([...local].map((pair) => [pair.subject, pair.digest]));
  const remoteBySubject = new Map([...remote].map((pair) => [pair.subject, pair.digest]));
  const subjects = new Set([...localBySubject.keys(), ...remoteBySubject.keys()]);
  return [...subjects]
    .toSorted(compare)
    .map((subject) => ({
      subject,
      local: localBySubject.get(subject),
      remote: remoteBySubject.get(subject),
    }))
    .filter((difference) => difference.local !== difference.remote);
}

/** The event IDs each side lacks, for one subject. */
export interface EventDifference {
  /** IDs the remote side has and the local side lacks: fetch these. Sorted. */
  missingLocally: Hash[];
  /** IDs the local side has and the remote side lacks: send these. Sorted. */
  missingRemotely: Hash[];
}

/**
 * Step 4 of the procedure: "for each differing subject, exchange the missing events". Compares
 * the event IDs both sides hold for one subject.
 */
export function diffEvents(local: Iterable<Hash>, remote: Iterable<Hash>): EventDifference {
  const localIds = new Set(local);
  const remoteIds = new Set(remote);
  return {
    missingLocally: [...remoteIds].filter((id) => !localIds.has(id)).toSorted(compare),
    missingRemotely: [...localIds].filter((id) => !remoteIds.has(id)).toSorted(compare),
  };
}
