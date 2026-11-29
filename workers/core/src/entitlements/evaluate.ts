/**
 * Entitlement decisions and pending prompts for a subject (protocol §8), from what the store
 * holds. The decision itself is the schema package's pure `entitled`; this module resolves its
 * inputs and derives the prompts.
 */
import { computeAcceptance, entitled, subjectKind, toTimestamp } from "@consentedge/schema";
import type {
  EntitlementsQuery,
  EntitlementsResponse,
  PartyState,
  Prompt,
  Purpose,
  PurposeDecision,
  StoredEvent,
} from "@consentedge/schema";
import type { GrantRecord, ManifestRecord, PolicyVersionRow, Store } from "../store/index.ts";
import { documentStates, INSTRUMENT_DOCUMENTS, type DocumentState } from "./documents.ts";

/** What the store holds about one party: the subject, or the organisation it acts within. */
export interface PartyRecords {
  grants: readonly GrantRecord[];
  /** The party's `accepted` and `notice_shown` events. */
  documentEvents: readonly StoredEvent[];
}

/** Everything a decision depends on, read from the store. */
export interface EntitlementState {
  /** The app's published manifest; null if none is published. */
  manifest: ManifestRecord | null;
  /** The purposes of the manifest that the deployment has enabled. */
  enabled: ReadonlySet<string>;
  /** The app's published policy versions. */
  published: readonly PolicyVersionRow[];
  subject: PartyRecords;
  /** Present when the query names an organisation. */
  organisation?: PartyRecords;
}

async function partyRecords(store: Store, app: string, subject: string): Promise<PartyRecords> {
  const [grants, documentEvents] = await Promise.all([
    store.getGrants(app, subject),
    store.subjectDocumentEvents(app, subject),
  ]);
  return { grants, documentEvents };
}

/** Reads what {@link evaluate} needs for one app and query. */
export async function loadEntitlementState(
  store: Store,
  app: string,
  query: EntitlementsQuery,
): Promise<EntitlementState> {
  const manifest = await store.getPublishedManifest(app);
  const [enabled, published, subject, organisation] = await Promise.all([
    store.enabledPurposes(manifest?.manifest.purposes.map((purpose) => purpose.id) ?? []),
    store.listPolicyVersions(app, { state: "published" }),
    partyRecords(store, app, query.subject),
    query.org === undefined ? undefined : partyRecords(store, app, query.org),
  ]);
  return { manifest, enabled, published, subject, ...(organisation ? { organisation } : {}) };
}

function partyState(
  records: PartyRecords,
  purpose: Purpose,
  document: DocumentState | undefined,
): PartyState {
  const stored = records.grants.find((grant) => grant.purpose === purpose.id);
  const grant =
    stored === undefined
      ? undefined
      : {
          state:
            stored.state === "granted" && stored.revision !== purpose.revision
              ? ("outdated" as const)
              : stored.state,
          revision: stored.revision,
        };
  const acceptance =
    document === undefined
      ? undefined
      : computeAcceptance(records.documentEvents, {
          document: document.document,
          currentRevision: document.revision,
        });
  return { grant, acceptedRevision: acceptance?.revision ?? null };
}

/** True when the party has seen a version of the document that is at least as new as `from`. */
function hasSeen(records: PartyRecords, document: DocumentState): boolean {
  return records.documentEvents.some((event) => {
    if (event.type !== "accepted" && event.type !== "notice_shown") return false;
    if (event.document !== document.document) return false;
    const effectiveAt = document.effectiveAt.get(event.policy);
    return effectiveAt !== undefined && effectiveAt >= document.noticeFrom;
  });
}

const CONSENT_PROMPT_REASONS = new Set(["consent_missing", "consent_outdated"]);
const ACCEPTANCE_PROMPT_REASONS = new Set([
  "terms_not_accepted",
  "terms_outdated",
  "organisation_not_accepted",
  "organisation_acceptance_outdated",
]);

/**
 * Decides every purpose of the published manifest for the subject and lists what the subject has
 * yet to be asked or shown (protocol §8).
 *
 * Prompts:
 * - `consent` for each enabled `consent` purpose that has no grant or a grant for an older
 *   revision. A withdrawal is an answer and does not prompt again.
 * - `acceptance` once per document whose acceptance an enabled purpose lacks, if a version of the
 *   document is published.
 * - `notice` for each published document the subject has not seen since its last change that was
 *   announced (not editorial), unless an acceptance prompt already covers the document.
 */
export function evaluate(
  query: EntitlementsQuery,
  state: EntitlementState,
  now: number,
): EntitlementsResponse {
  const kind = subjectKind(query.subject) ?? "device";
  const documents = documentStates(state.published);
  const decisions: PurposeDecision[] = [];
  const consent: Prompt[] = [];
  const acceptance = new Map<string, Prompt>();

  for (const purpose of state.manifest?.manifest.purposes ?? []) {
    const documentName = INSTRUMENT_DOCUMENTS[purpose.instrument];
    const document = documentName === undefined ? undefined : documents.get(documentName);
    const enabled = state.enabled.has(purpose.id);
    const decision = entitled({
      purpose: { id: purpose.id, instrument: purpose.instrument, revision: purpose.revision },
      enabled,
      documentRevision: document?.revision,
      subject: { kind, ...partyState(state.subject, purpose, document) },
      organisation:
        state.organisation === undefined
          ? undefined
          : partyState(state.organisation, purpose, document),
    });
    decisions.push({
      purpose: purpose.id,
      instrument: purpose.instrument,
      revision: purpose.revision,
      entitled: decision.entitled,
      reason: decision.reason,
      ...(decision.party === undefined ? {} : { party: decision.party }),
    });
    if (CONSENT_PROMPT_REASONS.has(decision.reason)) {
      consent.push({
        kind: "consent",
        purpose: purpose.id,
        revision: purpose.revision,
        ...(purpose.section === undefined ? {} : { section: purpose.section.hash }),
      });
    }
    if (ACCEPTANCE_PROMPT_REASONS.has(decision.reason) && document !== undefined) {
      acceptance.set(document.document, {
        kind: "acceptance",
        document: document.document,
        revision: document.revision,
        policy: document.latest.id,
      });
    }
  }

  const notices: Prompt[] = [];
  for (const document of [...documents.values()].toSorted((a, b) =>
    a.document.localeCompare(b.document),
  )) {
    if (acceptance.has(document.document) || hasSeen(state.subject, document)) continue;
    notices.push({ kind: "notice", document: document.document, policy: document.latest.id });
  }

  return {
    subject: query.subject,
    ...(query.org === undefined ? {} : { org: query.org }),
    manifest: state.manifest?.hash ?? null,
    decisions,
    prompts: [...consent, ...acceptance.values(), ...notices],
    evaluatedAt: toTimestamp(now),
  };
}
