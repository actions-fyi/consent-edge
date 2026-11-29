/**
 * Synchronisation with core by deterministic hashing (protocol §7): flush the outbox, compare
 * roots, then buckets, then subjects, and exchange the missing events in both directions.
 */
import {
  diffBuckets,
  diffEvents,
  diffSubjects,
  hashManifest,
  verifyEventId,
  type SubjectId,
} from "@consentedge/schema";
import type { Context } from "./context.ts";
import {
  getCurrentManifest,
  getPublishedPolicyVersions,
  getSubjectEvents,
  getSyncBucket,
  getSyncRoot,
} from "./core-client.ts";
import { processDeletions, type DeletionRun } from "./deletions.ts";
import { CoreResponseError } from "./errors.ts";
import { getMeta, META, setMeta } from "./db/meta.ts";
import { deliver, flushOutbox } from "./outbox.ts";
import { bucketSubjects, localRoot, refreshDigests, subjectEventIds } from "./state/digests.ts";
import {
  acceptEvents,
  applyEvents,
  eventsById,
  recomputeGrants,
  rejectedEventIds,
} from "./state/events.ts";
import {
  loadSnapshot,
  markReconciled,
  saveDeployment,
  saveDocumentVersion,
  savePublishedManifest,
} from "./state/snapshot.ts";
import { refreshCoreJwks } from "./verify.ts";

/** What one sync run did. */
export interface SyncResult {
  /** `false` when core could not be reached or answered with an error. Nothing is lost. */
  ok: boolean;
  /**
   * `true` when the whole procedure ran: afterwards both sides hold the same events (except
   * events core refused, which have left the synced set or wait to be offered again). Only a
   * complete run counts as reconciliation.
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
  /** Whether a newly published manifest was stored. */
  manifestChanged: boolean;
  /**
   * Policy versions in force that the app did not know: `policy.published` webhooks it missed,
   * caught up from core's list.
   */
  documentsChanged: number;
  /** The deletions carried out after the run. */
  deletions: DeletionRun;
  /** The failure, when `ok` is `false`. */
  error?: unknown;
}

/** Options of {@link sync}. */
export interface SyncOptions {
  /**
   * Exchange only these subjects, as after a `sync.poke`, and read the published manifest and
   * the deployment's switches again. Such a run is never `complete` and does not count as
   * reconciliation.
   */
  subjects?: readonly SubjectId[];
}

/**
 * Fetches the published manifest from core and stores it if it changed. Returns whether it did.
 * Core answering "nothing published" leaves the stored manifest alone.
 *
 * With the manifest comes what the deployment decides: which purposes are enabled and the skew
 * window (protocol §6, §8). Both are stored on every call, so that the app decides as core does.
 * If the skew window changed, every stored grant is computed again by the new rule.
 */
export async function refreshManifest(ctx: Context): Promise<boolean> {
  const current = await getCurrentManifest(ctx);
  if (!current) return false;
  const snapshot = await loadSnapshot(ctx);
  let changed = false;
  if (snapshot.manifestHash !== current.hash) {
    if (
      current.manifest.app !== ctx.app ||
      (await hashManifest(current.manifest)) !== current.hash
    ) {
      throw new CoreResponseError(
        "Core sent a manifest that is not this app's or not its hash",
        200,
      );
    }
    await savePublishedManifest(ctx, current);
    changed = true;
  }
  await saveDeployment(ctx, current.deployment);
  if (current.deployment.skewWindowSeconds * 1000 !== snapshot.skewWindowMs) {
    await recomputeGrants(ctx);
  }
  return changed;
}

/** What identifies a stored policy version and what core says about it. */
function versionKey(version: {
  document: string;
  locale: string;
  region: string;
  policy: string;
  tier?: string | null | undefined;
  noticeFrom?: string | null | undefined;
}): string {
  return [
    version.document,
    version.locale,
    version.region,
    version.policy,
    version.tier ?? "",
    version.noticeFrom ?? "",
  ].join("\n");
}

/**
 * Fetches the policy versions in force from core and stores those the app does not hold as core
 * lists them: the recovery for a `policy.published` webhook that never arrived. Without it the
 * purposes that rest on a document (`contract`, `processor_agreement`, `confidentiality_terms`)
 * would keep running on an acceptance of an earlier revision. Returns how many were new or
 * changed.
 */
export async function refreshDocuments(ctx: Context): Promise<number> {
  const inForce = await getPublishedPolicyVersions(ctx);
  if (!inForce) return 0;
  const known = new Set((await loadSnapshot(ctx)).documents.map(versionKey));
  let changed = 0;
  for (const version of inForce) {
    if (known.has(versionKey(version))) continue;
    await saveDocumentVersion(ctx, version);
    changed++;
  }
  return changed;
}

async function exchange(ctx: Context, subject: SubjectId, result: SyncResult): Promise<void> {
  const remote = (await getSubjectEvents(ctx, subject))?.events ?? [];
  for (const event of remote) {
    if (event.subject !== subject || !(await verifyEventId(event))) {
      throw new CoreResponseError("Core sent an event with a wrong subject or ID", 200);
    }
  }
  const difference = diffEvents(
    await subjectEventIds(ctx, subject),
    remote.map((event) => event.id),
  );
  if (difference.missingLocally.length > 0) {
    const wanted = new Set<string>(difference.missingLocally);
    const fresh = await applyEvents(
      ctx,
      remote.filter((event) => wanted.has(event.id)),
      { outbox: false },
    );
    result.received += fresh.length;
    // Events the app holds as refused, which core has after all: they count again.
    const refused = await rejectedEventIds(ctx, difference.missingLocally);
    await acceptEvents(
      ctx,
      remote.filter((event) => refused.has(event.id)),
    );
  }
  if (difference.missingRemotely.length > 0) {
    // Events core refused are not among these: they have left the synced set, or wait in the
    // outbox for their next attempt.
    const events = await eventsById(ctx, difference.missingRemotely);
    const delivery = await deliver(ctx, events);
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

async function readCursor(ctx: Context): Promise<Cursor | null> {
  const stored = await getMeta(ctx, META.syncCursor);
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
 * which keep differing for whatever reason cannot keep the others from their turn.
 */
async function differingSubjects(
  ctx: Context,
  limit: number,
): Promise<{ subjects: { bucket: number; subject: SubjectId }[]; more: boolean }> {
  const [remote, local] = [await getSyncRoot(ctx), await localRoot(ctx)];
  const cursor = await readCursor(ctx);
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
      const theirs = await getSyncBucket(ctx, bucket);
      const ours = await bucketSubjects(ctx, bucket);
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
 * Runs the sync procedure of protocol §7. Never throws because of core: an unreachable core gives
 * `ok: false`, and everything stays queued for the next run.
 *
 * A full run: send the outbox; refresh the published manifest, the policy versions in force and
 * core's key set; compare roots,
 * then the differing buckets, then exchange events for each differing subject, both ways. At most
 * `maxSubjectsPerSync` subjects are exchanged; a run that leaves subjects over is not `complete`,
 * and the next run goes on where it stopped.
 * A complete run records the reconciliation time (legal mapping C7).
 *
 * Events received from core take effect at once: a withdrawal switches the purpose off and, after
 * the exchange, the purpose's deletion callback runs (C6).
 */
export async function sync(ctx: Context, options: SyncOptions = {}): Promise<SyncResult> {
  const result: SyncResult = {
    ok: true,
    complete: false,
    sent: 0,
    rejected: 0,
    received: 0,
    subjects: 0,
    manifestChanged: false,
    documentsChanged: 0,
    deletions: { done: 0, superseded: 0, withoutCallback: 0, failed: 0 },
  };
  try {
    await ctx.ready();
    const flushed = await flushOutbox(ctx);
    result.sent += flushed.sent;
    result.rejected += flushed.rejected;

    if (options.subjects) {
      // A poke also says that something changed at core: the published manifest and what the
      // deployment has switched on are read again, so that a purpose switched off in the admin
      // dashboard stops here without waiting for the scheduled run.
      result.manifestChanged = await refreshManifest(ctx);
      for (const subject of [...new Set(options.subjects)].slice(0, ctx.maxSubjectsPerSync)) {
        await exchange(ctx, subject, result);
      }
    } else {
      result.manifestChanged = await refreshManifest(ctx);
      result.documentsChanged = await refreshDocuments(ctx);
      await refreshCoreJwks(ctx);
      const { subjects, more } = await differingSubjects(ctx, ctx.maxSubjectsPerSync);
      for (const { subject } of subjects) await exchange(ctx, subject, result);
      const last = subjects.at(-1);
      await setMeta(ctx, META.syncCursor, more && last ? JSON.stringify(last) : "");
      result.complete = !more;
      if (result.complete) await markReconciled(ctx);
    }
    await refreshDigests(ctx);
  } catch (error) {
    result.ok = false;
    result.complete = false;
    result.error = error;
    ctx.report("sync", error);
  }
  // Whatever arrived before a failure has taken effect and may owe a deletion.
  try {
    result.deletions = await processDeletions(ctx);
  } catch (error) {
    ctx.report("deletion", error);
  }
  return result;
}
