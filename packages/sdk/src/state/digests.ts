/**
 * The app's side of the digest tree (protocol §9): a digest per subject, per bucket, and the
 * root.
 *
 * Writing an event only marks its subject as dirty. The digests are brought up to date here,
 * before they are compared with core's, so that concurrent writes cannot leave a stale digest.
 */
import {
  asHash,
  BUCKET_COUNT,
  bucketDigest,
  bucketOf,
  hashString,
  rootDigest,
  subjectDigest,
  type Hash,
  type SubjectId,
} from "@consentedge/schema";
import type { Instance } from "../instance.ts";

/** A subject with its digest, as `GET /v1/sync/buckets/{n}` lists them. */
export interface SubjectDigestRow {
  subject: SubjectId;
  digest: Hash;
}

/**
 * The event IDs of a subject that the app shares with core: all it holds, except events core
 * refused, for good or until a later attempt (protocol §9: "Events core refused for good are not
 * part of the sender's digests"). A digest that covered them would differ from core's at every
 * run.
 */
export async function subjectEventIds(inst: Instance, subject: SubjectId): Promise<Hash[]> {
  const { results } = await inst.db
    .prepare(
      `SELECT e.id AS id FROM ${inst.t.events} e
       WHERE e.subject = ? AND NOT EXISTS (
         SELECT 1 FROM ${inst.t.outbox} o
         WHERE o.id = e.id AND (o.status = 'rejected' OR o.reason IS NOT NULL)
       )`,
    )
    .bind(subject)
    .all<{ id: string }>();
  return results.map((row) => asHash(row.id));
}

/** The subjects and digests of one bucket, sorted by subject. */
export async function bucketSubjects(inst: Instance, bucket: number): Promise<SubjectDigestRow[]> {
  const { results } = await inst.db
    .prepare(`SELECT subject, digest FROM ${inst.t.digests} WHERE bucket = ? ORDER BY subject`)
    .bind(bucket)
    .all<{ subject: string; digest: string }>();
  return results.map((row) => ({ subject: row.subject, digest: asHash(row.digest) }));
}

/**
 * Recomputes the digests of the subjects marked dirty, and of their buckets. Idempotent; a
 * subject marked again while this runs stays marked.
 */
export async function refreshDigests(inst: Instance): Promise<void> {
  await inst.ready();
  const { db, t } = inst;
  for (;;) {
    const { results: dirty } = await db
      .prepare(`SELECT subject, seq FROM ${t.dirty} LIMIT 80`)
      .all<{ subject: string; seq: number }>();
    if (dirty.length === 0) return;
    const buckets = new Set<number>();
    const statements: D1PreparedStatement[] = [];
    for (const { subject } of dirty) {
      const bucket = await bucketOf(subject);
      const ids = await subjectEventIds(inst, subject);
      buckets.add(bucket);
      statements.push(
        ids.length === 0
          ? db.prepare(`DELETE FROM ${t.digests} WHERE subject = ?`).bind(subject)
          : db
              .prepare(
                `INSERT INTO ${t.digests} (subject, bucket, digest) VALUES (?, ?, ?)
                 ON CONFLICT (subject) DO UPDATE SET digest = excluded.digest`,
              )
              .bind(subject, bucket, await subjectDigest(ids)),
      );
    }
    await db.batch(statements);
    for (const bucket of buckets) {
      await db
        .prepare(
          `INSERT INTO ${t.buckets} (n, digest) VALUES (?, ?)
           ON CONFLICT (n) DO UPDATE SET digest = excluded.digest`,
        )
        .bind(bucket, await bucketDigest(await bucketSubjects(inst, bucket)))
        .run();
    }
    // Clear the marks last, and only those no write has touched since: if anything above failed
    // or an event arrived meanwhile, the subject is simply done again.
    await db.batch(
      dirty.map(({ subject, seq }) =>
        db.prepare(`DELETE FROM ${t.dirty} WHERE subject = ? AND seq = ?`).bind(subject, seq),
      ),
    );
  }
}

/** The app's root and its 256 bucket digests, after bringing the digests up to date. */
export async function localRoot(inst: Instance): Promise<{ root: Hash; buckets: Hash[] }> {
  await refreshDigests(inst);
  const { results } = await inst.db
    .prepare(`SELECT n, digest FROM ${inst.t.buckets}`)
    .all<{ n: number; digest: string }>();
  const empty = await hashString("");
  const buckets: Hash[] = Array.from({ length: BUCKET_COUNT }, () => empty);
  for (const row of results) buckets[row.n] = asHash(row.digest);
  return { root: await rootDigest(buckets), buckets };
}
