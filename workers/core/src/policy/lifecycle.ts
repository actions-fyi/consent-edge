/**
 * The lifecycle of policy versions (protocol §5: "`pending` → `approved` → `published` at
 * `effectiveAt`, or `rejected`. A published version never changes").
 *
 * The versions one submission creates (every document, locale and region of one manifest at one
 * effective date) are a batch. A batch comes into force as a whole or not at all: the manifest
 * declares what the texts describe, so neither is in force without the other.
 */
import { canTransition, maxTier, toTimestamp } from "@consentedge/schema";
import type { Hash, PolicyVersionState } from "@consentedge/schema";
import { forbidden } from "../auth/refusal.ts";
import { documentStates } from "../entitlements/documents.ts";
import type { AdminCaller } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import type { PolicyVersionRow, Store } from "../store/index.ts";
import { enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";
import { isPrivacyContact, loadSettings } from "./settings.ts";

/** The `rejectedBy` of a version a newer submission replaced before anyone decided on it. */
export const SUPERSEDED = "superseded";

/** True for two versions of one batch: the same app, manifest and effective date. */
export function sameBatch(a: PolicyVersionRow, b: PolicyVersionRow): boolean {
  return (
    a.app === b.app &&
    a.version.manifest === b.version.manifest &&
    a.version.effectiveAt === b.version.effectiveAt
  );
}

function slot(row: PolicyVersionRow): string {
  return `${row.version.document}\n${row.version.locale}\n${row.version.region}`;
}

/** Where a batch stands. */
export interface BatchStatus {
  /**
   * The version that counts for each document, locale and region: the one created last. An
   * earlier one for the same place was replaced when the documents were assembled again.
   */
  live: PolicyVersionRow[];
  /**
   * `rejected`: a live version was rejected or superseded; the batch never comes into force.
   * `pending`: a live version awaits the privacy contact. `approved`: all are approved (or
   * published already) and the batch comes into force at its effective date. `published`: done.
   */
  state: PolicyVersionState;
}

/** Works out where the batch of `rows` stands. `rows` are the versions of one batch. */
export function batchStatus(rows: readonly PolicyVersionRow[]): BatchStatus {
  const newest = new Map<string, PolicyVersionRow>();
  for (const row of rows) {
    const known = newest.get(slot(row));
    if (
      !known ||
      row.createdAt > known.createdAt ||
      (row.createdAt === known.createdAt && row.id > known.id)
    ) {
      newest.set(slot(row), row);
    }
  }
  const live = [...newest.values()];
  const has = (state: PolicyVersionState): boolean => live.some((row) => row.state === state);
  const state = has("rejected")
    ? "rejected"
    : has("pending")
      ? "pending"
      : has("approved")
        ? "approved"
        : "published";
  return { live, state };
}

/** Reads the batch a version belongs to. */
export async function batchOf(store: Store, row: PolicyVersionRow): Promise<BatchStatus> {
  const rows = await store.findPolicyVersions({ app: row.app, manifest: row.version.manifest });
  return batchStatus(rows.filter((other) => sameBatch(other, row)));
}

async function decide(
  store: Store,
  id: Hash,
  admin: AdminCaller,
  to: Extract<PolicyVersionState, "approved" | "rejected">,
  now: number,
): Promise<PolicyVersionRow> {
  const row = await store.getPolicyVersion(id);
  if (!row) throw new HttpProblem("not_found", { detail: "No such policy version." });
  const settings = await loadSettings(store);
  if (settings.privacyContact === null) {
    throw forbidden("privacy_contact_missing", "The deployment has not named a privacy contact.");
  }
  const { identity } = admin;
  if (!isPrivacyContact(settings, admin)) {
    throw forbidden("not_privacy_contact", "Only the privacy contact decides on policy versions.");
  }
  const at = toTimestamp(now);
  const batch = await batchOf(store, row);
  if (to === "approved" && row.state === "pending" && batch.state === "rejected") {
    // Approving it would have no effect: a batch with a rejected version never comes into force.
    throw new HttpProblem("invalid_transition", {
      detail: "Another version of the same submission was rejected. Submit the change again.",
      extensions: { state: row.state, code: "batch_rejected" },
    });
  }
  const moved =
    canTransition(row.state, to) &&
    (await store.transitionPolicyVersion(
      id,
      row.state,
      to === "approved"
        ? { state: to, approvedAt: at, approvedBy: identity }
        : { state: to, rejectedAt: at, rejectedBy: identity },
    ));
  if (!moved) {
    throw new HttpProblem("invalid_transition", {
      detail: `A version in state ${row.state} cannot become ${to}.`,
      extensions: { state: row.state },
    });
  }
  if (to === "rejected") {
    // A rejection is about the submission: what awaits a decision with it is rejected as well.
    for (const sibling of batch.live) {
      if (sibling.id === id || sibling.state !== "pending") continue;
      await store.transitionPolicyVersion(sibling.id, "pending", {
        state: "rejected",
        rejectedAt: at,
        rejectedBy: identity,
      });
    }
  }
  return (await store.getPolicyVersion(id)) ?? row;
}

/**
 * Approves a pending version. Only the privacy contact may (glossary: Privacy contact).
 * Answers 403 for anyone else, `invalid_transition` unless the version
 * is pending.
 */
export function approveVersion(
  store: Store,
  id: Hash,
  admin: AdminCaller,
  now: number,
): Promise<PolicyVersionRow> {
  return decide(store, id, admin, "approved", now);
}

/** Rejects a pending version. Same rules as {@link approveVersion}. An approved version stays. */
export function rejectVersion(
  store: Store,
  id: Hash,
  admin: AdminCaller,
  now: number,
): Promise<PolicyVersionRow> {
  return decide(store, id, admin, "rejected", now);
}

/**
 * The revision a document has once `row` is published. A document starts at revision 1. A batch
 * in which any version of the document is `breaking` raises it by one; any other keeps it.
 * Versions of one batch (the same document in several locales and regions) share the revision:
 * a change that is breaking for one locale asks everyone to accept again, because acceptances
 * name the document's revision, not a locale's.
 *
 * `published` are the published versions of the document; `batch` the versions of `row`'s batch.
 */
export function revisionOnPublication(
  row: PolicyVersionRow,
  published: readonly PolicyVersionRow[],
  batch: readonly PolicyVersionRow[] = [row],
): number {
  const sibling = published.find((other) => sameBatch(other, row));
  if (sibling) return sibling.revision;
  const current = Math.max(0, ...published.map((other) => other.revision));
  const tier = maxTier(
    [row, ...batch]
      .filter((other) => other.version.document === row.version.document)
      .map((other) => other.tier),
  );
  return tier === "breaking" && current > 0 ? current + 1 : Math.max(current, 1);
}

async function publishBatch(
  store: Store,
  live: readonly PolicyVersionRow[],
  now: number,
  clock: { manifest: number },
): Promise<PolicyVersionRow[]> {
  const due = live.filter((row) => row.state === "approved");
  const first = due[0];
  if (!first) return [];
  const { app } = first;
  const revisions = new Map<string, number>();
  for (const row of due) {
    const { document } = row.version;
    if (revisions.has(document)) continue;
    const published = await store.listPolicyVersions(app, { document, state: "published" });
    revisions.set(document, revisionOnPublication(row, published, live));
  }
  const current = await store.getPublishedManifest(app);
  const next =
    current?.hash === first.version.manifest
      ? null
      : await store.getManifest(first.version.manifest);
  let manifestAt: string | undefined;
  if (next) {
    // Manifests that come into force in one run get distinct, increasing times, so that "the
    // one published last" is well defined.
    clock.manifest = Math.max(
      clock.manifest + 1,
      current?.publishedAt ? Date.parse(current.publishedAt) + 1 : 0,
    );
    manifestAt = toTimestamp(clock.manifest);
  }
  const publishedAt = toTimestamp(now);
  const moved = new Set(
    await store.publishBatch({
      app,
      versions: due.map((row) => ({
        id: row.id,
        revision: revisions.get(row.version.document) ?? row.revision,
      })),
      publishedAt,
      ...(next && manifestAt !== undefined
        ? { manifest: { hash: next.hash, at: manifestAt } }
        : {}),
      purposeSettings: (next?.manifest.purposes ?? []).map((purpose) => ({
        purpose: purpose.id,
        enabled: !purpose.optional,
      })),
    }),
  );
  const result: PolicyVersionRow[] = [];
  for (const row of due) {
    if (!moved.has(row.id)) continue;
    result.push({
      ...row,
      state: "published",
      publishedAt,
      revision: revisions.get(row.version.document) ?? row.revision,
    });
  }
  return result;
}

/**
 * Enqueues the `policy.published` webhook for every published version that was not announced
 * yet. The mark is set before the webhook is enqueued and taken back if enqueuing fails, so a
 * version is announced once, and one whose announcement failed is announced by a later run.
 */
async function announce(store: Store, queue: WebhookQueue, now: number): Promise<void> {
  const waiting = await store.findPolicyVersions({ unannounced: true });
  const states = new Map<string, ReturnType<typeof documentStates>>();
  for (const row of waiting) {
    let documents = states.get(row.app);
    if (!documents) {
      documents = documentStates(await store.listPolicyVersions(row.app, { state: "published" }));
      states.set(row.app, documents);
    }
    if (!(await store.markAnnounced(row.id, toTimestamp(now)))) continue;
    try {
      await enqueueWebhook(queue, row.app, {
        type: "policy.published",
        policy: row.id,
        document: row.version.document,
        locale: row.version.locale,
        region: row.version.region,
        revision: row.revision,
        manifest: row.version.manifest,
        effectiveAt: row.version.effectiveAt,
        tier: row.tier,
        noticeFrom: documents.get(row.version.document)?.noticeFrom ?? row.version.effectiveAt,
      });
    } catch (error) {
      await store.clearAnnounced(row.id);
      throw error;
    }
  }
}

/**
 * Publishes every batch whose versions are all approved and whose effective date has come
 * (protocol §5), oldest first. A batch with a version that is still pending waits; one with a
 * rejected version never comes into force. For each batch, in one transaction: its versions
 * become `published` with their document revision; if it belongs to another manifest than the
 * app's published one, that manifest comes into force (and with it the purpose revisions it
 * declares, protocol §4); and purposes the deployment has no setting for get one, required
 * purposes enabled and optional ones switched off. Then a `policy.published` webhook is enqueued
 * for every published version that has none yet, including those of an earlier run that failed
 * before it got there. Must run behind the publish lock. Returns what was published.
 */
export async function publishDue(
  store: Store,
  queue: WebhookQueue,
  now: number,
): Promise<PolicyVersionRow[]> {
  const due = await store.findPolicyVersions({
    state: "approved",
    effectiveUntil: toTimestamp(now),
  });
  const result: PolicyVersionRow[] = [];
  const seen: PolicyVersionRow[] = [];
  const clock = { manifest: now };
  let failure: unknown;
  for (const row of due) {
    if (seen.some((other) => sameBatch(other, row))) continue;
    seen.push(row);
    try {
      const batch = await batchOf(store, row);
      if (batch.state !== "approved") continue;
      result.push(...(await publishBatch(store, batch.live, now, clock)));
    } catch (error) {
      // The other batches are still published; the next run tries this one again.
      failure ??= error;
    }
  }
  await announce(store, queue, now);
  if (failure !== undefined) throw failure;
  return result;
}
