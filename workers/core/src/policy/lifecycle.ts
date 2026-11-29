/**
 * The lifecycle of policy versions (protocol §5: "`pending` → `approved` → `published` at
 * `effectiveAt`, or `rejected`. A published version never changes").
 */
import { canTransition, toTimestamp } from "@consentedge/schema";
import type { Hash, PolicyVersionState } from "@consentedge/schema";
import { forbidden } from "../auth/refusal.ts";
import { HttpProblem } from "../http/problem.ts";
import type { PolicyVersionRow, Store } from "../store/index.ts";
import { enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";
import { isPrivacyContact, loadSettings } from "./settings.ts";

/** The `rejectedBy` of a version a newer submission replaced before anyone decided on it. */
export const SUPERSEDED = "superseded";

async function decide(
  store: Store,
  id: Hash,
  identity: string,
  to: Extract<PolicyVersionState, "approved" | "rejected">,
  now: number,
): Promise<PolicyVersionRow> {
  const row = await store.getPolicyVersion(id);
  if (!row) throw new HttpProblem("not_found", { detail: "No such policy version." });
  const settings = await loadSettings(store);
  if (settings.privacyContact === null) {
    throw forbidden("privacy_contact_missing", "The deployment has not named a privacy contact.");
  }
  if (!isPrivacyContact(settings, identity)) {
    throw forbidden("not_privacy_contact", "Only the privacy contact decides on policy versions.");
  }
  const at = toTimestamp(now);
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
  return (await store.getPolicyVersion(id)) ?? row;
}

/**
 * Approves a pending version. Only the privacy contact may (glossary: Privacy contact;
 * implementation note B12). Answers 403 for anyone else, `invalid_transition` unless the version
 * is pending.
 */
export function approveVersion(
  store: Store,
  id: Hash,
  identity: string,
  now: number,
): Promise<PolicyVersionRow> {
  return decide(store, id, identity, "approved", now);
}

/** Rejects a pending version. Same rules as {@link approveVersion}. An approved version stays. */
export function rejectVersion(
  store: Store,
  id: Hash,
  identity: string,
  now: number,
): Promise<PolicyVersionRow> {
  return decide(store, id, identity, "rejected", now);
}

/** True for two versions that one submission created: the same manifest at the same moment. */
export function sameBatch(a: PolicyVersionRow, b: PolicyVersionRow): boolean {
  return (
    a.app === b.app && a.version.manifest === b.version.manifest && a.createdAt === b.createdAt
  );
}

/**
 * The revision a document has once `row` is published. A document starts at revision 1. A version
 * whose tier is `breaking` raises it by one; any other keeps it. Versions of one submission (the
 * same document in several locales and regions) share the revision, whenever each is published.
 */
export function revisionOnPublication(
  row: PolicyVersionRow,
  published: readonly PolicyVersionRow[],
): number {
  const sibling = published.find((other) => sameBatch(other, row));
  if (sibling) return sibling.revision;
  const current = Math.max(0, ...published.map((other) => other.revision));
  return row.tier === "breaking" && current > 0 ? current + 1 : Math.max(current, 1);
}

/**
 * Publishes every approved version whose effective date has come (protocol §5), oldest first.
 * For each: the version becomes `published` with its document revision; if it belongs to another
 * manifest than the app's published one, that manifest comes into force (and with it the purpose
 * revisions it declares, protocol §4); purposes the deployment has no setting for get one,
 * required purposes enabled and optional ones switched off; and a `policy.published` webhook is
 * enqueued. Must run behind the publish lock. Returns what was published.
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
  // Manifests that come into force in one run get distinct, increasing times, so that "the one
  // published last" is well defined.
  let manifestClock = now;
  for (const row of due) {
    const published = await store.listPolicyVersions(row.app, {
      document: row.version.document,
      state: "published",
    });
    const revision = revisionOnPublication(row, published);
    const publishedAt = toTimestamp(now);
    const moved = await store.transitionPolicyVersion(row.id, "approved", {
      state: "published",
      publishedAt,
      revision,
    });
    if (!moved) continue;

    const current = await store.getPublishedManifest(row.app);
    if (current?.hash !== row.version.manifest) {
      const next = await store.getManifest(row.version.manifest);
      if (next) {
        manifestClock = Math.max(
          manifestClock + 1,
          current?.publishedAt ? Date.parse(current.publishedAt) + 1 : 0,
        );
        const at = toTimestamp(manifestClock);
        await store.publishManifest(row.app, next.hash, at);
        await store.initPurposeSettings(
          next.manifest.purposes.map((purpose) => ({
            purpose: purpose.id,
            enabled: !purpose.optional,
          })),
          at,
        );
      }
    }

    await enqueueWebhook(queue, row.app, {
      type: "policy.published",
      policy: row.id,
      document: row.version.document,
      locale: row.version.locale,
      region: row.version.region,
      revision,
      manifest: row.version.manifest,
      effectiveAt: row.version.effectiveAt,
    });
    result.push({ ...row, state: "published", publishedAt, revision });
  }
  return result;
}
