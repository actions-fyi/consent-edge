/**
 * The consent state of one party: its consent version, its grants, and how long they last
 * (protocol §7, "Consent version", "Validity").
 */
import * as v from "valibot";
import { durationSeconds } from "./duration.ts";
import { isConsentEvent, type StoredEvent } from "./events.ts";
import {
  comparePositions,
  computeGrant,
  erasurePosition,
  GrantStateSchema,
  isExpired,
  type GrantExpiry,
} from "./grant.ts";
import { HashSchema } from "./hash.ts";
import {
  DeclarationIdSchema,
  subjectKind,
  SubjectSchema,
  type DeclarationId,
  type SubjectId,
} from "./identifiers.ts";
import { PolicyVersionNumberSchema, type PolicyVersion } from "./policy-version.ts";
import { subjectDigest } from "./sync.ts";
import { TimestampSchema, type Timestamp } from "./time.ts";

/**
 * How long a consent lasts unless the site sets another validity: one year, counted as 365 days
 * (protocol §7, "Validity"). There is one validity for the whole consent, not one per declaration.
 */
export const DEFAULT_CONSENT_VALIDITY = "P1Y";

/** A validity (an ISO 8601 duration) in milliseconds. Throws a `TypeError` for anything else. */
export function consentValidityMs(validity: string = DEFAULT_CONSENT_VALIDITY): number {
  return durationSeconds(validity) * 1000;
}

/**
 * True when a consent given at `givenAt` has expired at `now`: the validity has passed
 * (protocol §7). After that the party is asked again at the next visit.
 */
export function consentExpired(
  givenAt: Timestamp,
  now: Date | number,
  validity: string = DEFAULT_CONSENT_VALIDITY,
): boolean {
  return isExpired(givenAt, { now, validityMs: consentValidityMs(validity) });
}

/**
 * The consent version of a party (protocol §7): the number of its `consent`, `withdrawn` and
 * `merged` events, each ID counted once. It is 0 for a party without any, and rises by one with
 * every such record, so two holders of the same records compute the same number. If `subject` is
 * given, events of other subjects are ignored.
 */
export function consentVersion(events: Iterable<StoredEvent>, subject?: SubjectId): number {
  const ids = new Set<string>();
  for (const event of events) {
    if (subject !== undefined && event.subject !== subject) continue;
    if (isConsentEvent(event)) ids.add(event.id);
  }
  return ids.size;
}

/** Valibot schema for one grant in a consent state. */
export const ConsentGrantSchema = v.object({
  state: GrantStateSchema,
  /** The revision the deciding record names. Only where it allows the declaration. */
  revision: v.exactOptional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  /** When the consent was given. The validity counts from here. */
  since: v.exactOptional(TimestampSchema),
  /** True when it was given while the Global Privacy Control signal was set. */
  gpc: v.exactOptional(v.literal(true)),
});
/** One grant in a consent state. */
export type ConsentGrant = v.InferOutput<typeof ConsentGrantSchema>;

/**
 * Valibot schema for the consent state of one party (protocol §7). It is what the middleware's
 * cookies and the consent header carry and what core answers.
 */
export const ConsentStateSchema = v.object({
  subject: SubjectSchema,
  /** The number of the policy version in force the state was computed against; `null` if none. */
  policyVersion: v.nullable(PolicyVersionNumberSchema),
  /** The party's consent version ({@link consentVersion}). */
  consentVersion: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  /**
   * The subject digest over all the party's event IDs (protocol §9), for validation. Present
   * when the issuer holds the records. The middleware leaves it out once it has added records
   * core has not confirmed.
   */
  digest: v.exactOptional(HashSchema),
  /** The party's latest `consent` record: the policy version it answered, and when. */
  answered: v.nullable(v.object({ version: PolicyVersionNumberSchema, at: TimestampSchema })),
  /** The grant of every optional declaration of the version in force. */
  grants: v.record(DeclarationIdSchema, ConsentGrantSchema),
});
/** The consent state of one party. */
export type ConsentState = v.InferOutput<typeof ConsentStateSchema>;

/** Input of {@link computeConsentState}. */
export interface ConsentStateInput {
  subject: SubjectId;
  /** Events of the party. Events of other subjects are ignored. */
  events: Iterable<StoredEvent>;
  /** The policy version in force; `null` when none is. */
  version: Pick<PolicyVersion, "number" | "declarations"> | null;
  /** The current time and the site's validity. Without it nothing reads `expired`. */
  expiry?: GrantExpiry | undefined;
  /** Skew window in milliseconds (protocol §7). */
  skewWindowMs?: number;
}

/**
 * Computes the consent state of one party from its events and the policy version in force
 * (protocol §7): the grant of each optional declaration, the consent version, the version the
 * party last answered and the subject digest. Throws a `TypeError` if `subject` is not a subject
 * ID.
 */
export async function computeConsentState(input: ConsentStateInput): Promise<ConsentState> {
  if (subjectKind(input.subject) === undefined) throw new TypeError("Not a subject ID");
  const events = [...input.events].filter((event) => event.subject === input.subject);
  const grants: Record<DeclarationId, ConsentGrant> = {};
  for (const declaration of input.version?.declarations ?? []) {
    if (!declaration.optional) continue;
    const grant = computeGrant(events, {
      declaration: declaration.id,
      currentRevision: declaration.revision,
      expiry: input.expiry,
      ...(input.skewWindowMs === undefined ? {} : { skewWindowMs: input.skewWindowMs }),
    });
    grants[declaration.id] = {
      state: grant.state,
      ...(grant.revision === undefined ? {} : { revision: grant.revision }),
      ...(grant.since === undefined ? {} : { since: grant.since }),
      ...(grant.gpc === true ? { gpc: true as const } : {}),
    };
  }
  // What was erased was never answered: only a consent after the erasure counts.
  const erased = erasurePosition(events);
  let latest: Extract<StoredEvent, { type: "consent" }> | undefined;
  for (const event of events) {
    if (event.type !== "consent") continue;
    if (
      erased &&
      comparePositions({ ms: Date.parse(event.occurredAt), id: event.id }, erased) <= 0
    ) {
      continue;
    }
    if (
      !latest ||
      event.occurredAt > latest.occurredAt ||
      (event.occurredAt === latest.occurredAt && event.id > latest.id)
    ) {
      latest = event;
    }
  }
  return {
    subject: input.subject,
    policyVersion: input.version?.number ?? null,
    consentVersion: consentVersion(events),
    digest: await subjectDigest(events.map((event) => event.id)),
    answered: latest ? { version: latest.version, at: latest.occurredAt } : null,
    grants,
  };
}

/**
 * A consent state as it reads at `expiry.now` (protocol §7, "Validity"): every `granted` grant
 * whose consent was given at least the validity ago becomes `expired`. The middleware applies it
 * to the state in a cookie, which may have been written long before.
 */
export function refreshConsentState(state: ConsentState, expiry: GrantExpiry): ConsentState {
  const grants: Record<DeclarationId, ConsentGrant> = {};
  for (const [id, grant] of Object.entries(state.grants)) {
    grants[id] =
      grant.state === "granted" && grant.since !== undefined && isExpired(grant.since, expiry)
        ? { ...grant, state: "expired" }
        : grant;
  }
  return { ...state, grants };
}
