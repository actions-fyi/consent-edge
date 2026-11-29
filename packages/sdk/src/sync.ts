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
import { deliver, flushOutbox } from "./outbox.ts";
import { bucketSubjects, localRoot, refreshDigests, subjectEventIds } from "./state/digests.ts";
import { applyEvents, eventsById } from "./state/events.ts";
import {
  loadSnapshot,
  markReconciled,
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
   * events core refused). Only a complete run counts as reconciliation.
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
   * Exchange only these subjects, as after a `sync.poke`. Such a run is never `complete` and does
   * not count as reconciliation.
   */
  subjects?: readonly SubjectId[];
}

/**
 * Fetches the published manifest from core and stores it if it changed. Returns whether it did.
 * Core answering "nothing published" leaves the stored manifest alone.
 */
export async function refreshManifest(ctx: Context): Promise<boolean> {
  const current = await getCurrentManifest(ctx);
  if (!current) return false;
  const snapshot = await loadSnapshot(ctx);
  if (snapshot.manifestHash === current.hash) return false;
  if (current.manifest.app !== ctx.app || (await hashManifest(current.manifest)) !== current.hash) {
    throw new CoreResponseError("Core sent a manifest that is not this app's or not its hash", 200);
  }
  await savePublishedManifest(ctx, current);
  return true;
}

/**
 * Fetches the policy versions in force from core and stores those the app does not hold: the
 * recovery for a `policy.published` webhook that never arrived. Without it the purposes that rest
 * on a document (`contract`, `processor_agreement`, `confidentiality_terms`) would stay as they
 * were until the next webhook. Returns how many were new.
 */
export async function refreshDocuments(ctx: Context): Promise<number> {
  const inForce = await getPublishedPolicyVersions(ctx);
  if (!inForce) return 0;
  const known = new Set(
    (await loadSnapshot(ctx)).documents.map(
      (version) => `${version.document}\n${version.locale}\n${version.region}\n${version.policy}`,
    ),
  );
  let changed = 0;
  for (const version of inForce) {
    const key = `${version.document}\n${version.locale}\n${version.region}\n${version.policy}`;
    if (known.has(key)) continue;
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
  }
  if (difference.missingRemotely.length > 0) {
    // Events core has refused before are not offered again.
    const { results: refused } = await ctx.db
      .prepare(`SELECT id FROM ${ctx.t.outbox} WHERE subject = ? AND status = 'rejected'`)
      .bind(subject)
      .all<{ id: string }>();
    const skip = new Set(refused.map((row) => row.id));
    const events = await eventsById(
      ctx,
      difference.missingRemotely.filter((id) => !skip.has(id)),
    );
    const delivery = await deliver(ctx, events);
    result.sent += delivery.sent;
    result.rejected += delivery.rejected;
  }
  result.subjects++;
}

async function differingSubjects(ctx: Context): Promise<SubjectId[]> {
  const [remote, local] = [await getSyncRoot(ctx), await localRoot(ctx)];
  const subjects: SubjectId[] = [];
  for (const bucket of diffBuckets(local, remote)) {
    const theirs = await getSyncBucket(ctx, bucket);
    const ours = await bucketSubjects(ctx, bucket);
    for (const difference of diffSubjects(ours, theirs.subjects)) {
      subjects.push(difference.subject);
    }
    if (subjects.length > ctx.maxSubjectsPerSync) break;
  }
  return subjects;
}

/**
 * Runs the sync procedure of protocol §7. Never throws because of core: an unreachable core gives
 * `ok: false`, and everything stays queued for the next run.
 *
 * A full run: send the outbox; refresh the published manifest, the policy versions in force and
 * core's key set; compare roots,
 * then the differing buckets, then exchange events for each differing subject, both ways. At most
 * `maxSubjectsPerSync` subjects are exchanged; a run that leaves subjects over is not `complete`.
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
      for (const subject of [...new Set(options.subjects)].slice(0, ctx.maxSubjectsPerSync)) {
        await exchange(ctx, subject, result);
      }
    } else {
      result.manifestChanged = await refreshManifest(ctx);
      result.documentsChanged = await refreshDocuments(ctx);
      await refreshCoreJwks(ctx);
      const subjects = await differingSubjects(ctx);
      for (const subject of subjects.slice(0, ctx.maxSubjectsPerSync)) {
        await exchange(ctx, subject, result);
      }
      result.complete = subjects.length <= ctx.maxSubjectsPerSync;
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
