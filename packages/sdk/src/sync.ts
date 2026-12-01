/**
 * Synchronisation with core by deterministic hashing (protocol §9): flush the outbox, compare
 * roots, then buckets, then subjects, and exchange the missing events in both directions.
 */
import {
  diffBuckets,
  diffEvents,
  diffSubjects,
  verifyEventId,
  type SubjectId,
} from "@consentedge/schema";
import { getSubjectEvents, getSyncBucket, getSyncRoot } from "./core-client.ts";
import { getMeta, META, setMeta } from "./db/meta.ts";
import { processDeletions, type DeletionRun } from "./deletions.ts";
import { CoreResponseError } from "./errors.ts";
import type { Instance } from "./instance.ts";
import { deliver, flushOutbox } from "./outbox.ts";
import { bucketSubjects, localRoot, refreshDigests, subjectEventIds } from "./state/digests.ts";
import { acceptEvents, applyEvents, eventsById, rejectedEventIds } from "./state/events.ts";
import { refreshPolicy } from "./state/policy.ts";
import { refreshSettings } from "./state/settings.ts";
import { refreshCoreJwks } from "./verify.ts";

/** What one sync run did. */
export interface SyncResult {
  /** `false` when core could not be reached or answered with an error. Nothing is lost. */
  ok: boolean;
  /**
   * `true` when the whole procedure ran: afterwards both sides hold the same events, except
   * events core refused.
   */
  complete: boolean;
  /** Events delivered to core, from the outbox and from the exchange. */
  sent: number;
  /** Events core refused. */
  rejected: number;
  /** Events received from core that the app did not have. */
  received: number;
  /** Subjects whose events were exchanged. */
  subjects: number;
  /** Whether another policy version in force was stored. */
  policyChanged: boolean;
  /** The deletions carried out after the run. */
  deletions: DeletionRun;
  /** The failure, when `ok` is `false`. */
  error?: unknown;
}

/** Options of {@link sync}. */
export interface SyncOptions {
  /**
   * Exchange only these subjects, as after a `sync.poke`. Such a run is never `complete`.
   */
  subjects?: readonly SubjectId[];
}

async function exchange(inst: Instance, subject: SubjectId, result: SyncResult): Promise<void> {
  const remote = (await getSubjectEvents(inst, subject))?.events ?? [];
  for (const event of remote) {
    // Protocol §9: an event from core is accepted only if its ID is the hash of its content and
    // its subject is the one asked for.
    if (event.subject !== subject || event.app !== inst.app || !(await verifyEventId(event))) {
      throw new CoreResponseError("Core sent an event with a wrong subject, app or ID", 200);
    }
  }
  const difference = diffEvents(
    await subjectEventIds(inst, subject),
    remote.map((event) => event.id),
  );
  if (difference.missingLocally.length > 0) {
    const wanted = new Set<string>(difference.missingLocally);
    const fresh = await applyEvents(
      inst,
      remote.filter((event) => wanted.has(event.id)),
      { outbox: false },
    );
    result.received += fresh.length;
    // Events the app holds as refused, which core has after all: they count again.
    const refused = await rejectedEventIds(inst, difference.missingLocally);
    await acceptEvents(
      inst,
      remote.filter((event) => refused.has(event.id)),
    );
  }
  if (difference.missingRemotely.length > 0) {
    const events = await eventsById(inst, difference.missingRemotely);
    const delivery = await deliver(inst, events);
    result.sent += delivery.sent;
    result.rejected += delivery.rejected;
  }
  result.subjects++;
}

/** Where the last incomplete run stopped: the next one goes on after it. */
interface Cursor {
  bucket: number;
  subject: string;
}

async function readCursor(inst: Instance): Promise<Cursor | null> {
  const stored = await getMeta(inst, META.syncCursor);
  if (stored === undefined || stored === "") return null;
  try {
    const cursor = JSON.parse(stored) as Partial<Cursor>;
    return typeof cursor.bucket === "number" && typeof cursor.subject === "string"
      ? { bucket: cursor.bucket, subject: cursor.subject }
      : null;
  } catch {
    return null;
  }
}

/**
 * The subjects whose digests differ, at most `limit`, and whether there are more. The search
 * starts after the place where the last incomplete run stopped and wraps around, so that subjects
 * which keep differing cannot keep the others from their turn.
 */
async function differingSubjects(
  inst: Instance,
  limit: number,
): Promise<{ subjects: { bucket: number; subject: SubjectId }[]; more: boolean }> {
  const [remote, local] = [await getSyncRoot(inst), await localRoot(inst)];
  if (remote.root === local.root) return { subjects: [], more: false };
  const cursor = await readCursor(inst);
  const differing = diffBuckets(local, remote);
  const start = cursor?.bucket ?? 0;
  const rotated = [
    ...differing.filter((bucket) => bucket >= start),
    ...differing.filter((bucket) => bucket < start),
  ];
  // The bucket the last run stopped in is looked at twice: first for what comes after the
  // subject it stopped at, and at the very end for what comes before.
  const visits = rotated.map((bucket) => ({ bucket, part: "all" as "all" | "after" | "before" }));
  if (cursor && visits[0]?.bucket === cursor.bucket) {
    visits[0].part = "after";
    visits.push({ bucket: cursor.bucket, part: "before" });
  }
  const subjects: { bucket: number; subject: SubjectId }[] = [];
  const seen = new Map<number, SubjectId[]>();
  for (const { bucket, part } of visits) {
    let differences = seen.get(bucket);
    if (!differences) {
      const theirs = await getSyncBucket(inst, bucket);
      const ours = await bucketSubjects(inst, bucket);
      differences = diffSubjects(ours, theirs.subjects).map((difference) => difference.subject);
      seen.set(bucket, differences);
    }
    for (const subject of differences) {
      if (part === "after" && cursor && subject <= cursor.subject) continue;
      if (part === "before" && cursor && subject > cursor.subject) continue;
      if (subjects.length === limit) return { subjects, more: true };
      subjects.push({ bucket, subject });
    }
  }
  return { subjects, more: false };
}

/**
 * Runs the sync procedure of protocol §9. Never throws because of core: an unreachable core gives
 * `ok: false`, and everything stays queued for the next run.
 *
 * A full run: send the outbox; read the policy version in force, the site's settings and core's
 * key set; compare
 * roots, then the differing buckets, then exchange events for each differing subject, both ways.
 * At most `maxSubjectsPerSync` subjects are exchanged; a run that leaves subjects over is not
 * `complete`, and the next run goes on where it stopped.
 *
 * Events received from core take effect at once: a withdrawal switches the declaration off for
 * the party and, after the exchange, the data labelled with it is deleted.
 */
export async function sync(inst: Instance, options: SyncOptions = {}): Promise<SyncResult> {
  const result: SyncResult = {
    ok: true,
    complete: false,
    sent: 0,
    rejected: 0,
    received: 0,
    subjects: 0,
    policyChanged: false,
    deletions: { done: 0, superseded: 0, failed: 0, tasks: 0 },
  };
  try {
    await inst.ready();
    const flushed = await flushOutbox(inst);
    result.sent += flushed.sent;
    result.rejected += flushed.rejected;
    result.policyChanged = await refreshPolicy(inst);
    await refreshSettings(inst);
    if (options.subjects) {
      for (const subject of [...new Set(options.subjects)].slice(0, inst.maxSubjectsPerSync)) {
        await exchange(inst, subject, result);
      }
    } else {
      await refreshCoreJwks(inst);
      const { subjects, more } = await differingSubjects(inst, inst.maxSubjectsPerSync);
      for (const { subject } of subjects) await exchange(inst, subject, result);
      const last = subjects.at(-1);
      await setMeta(inst, META.syncCursor, more && last ? JSON.stringify(last) : "");
      result.complete = !more;
      if (result.complete) {
        await setMeta(inst, META.reconciledAt, new Date(inst.now()).toISOString());
      }
    }
    await refreshDigests(inst);
  } catch (error) {
    result.ok = false;
    result.complete = false;
    result.error = error;
    inst.report("sync", error);
  }
  // Whatever arrived before a failure has taken effect and may owe a deletion.
  try {
    result.deletions = await processDeletions(inst);
  } catch (error) {
    inst.report("deletion", error);
  }
  return result;
}
