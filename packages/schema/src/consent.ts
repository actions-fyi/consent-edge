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
  isAskAgainDue,
  isExpired,
  type GrantExpiry,
  type RecordPosition,
} from "./grant.ts";
import { HashSchema, type Hash } from "./hash.ts";
import {
  DeclarationIdListSchema,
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

/**
 * How long before the expiry a party is asked again unless the site sets another lead: 90 days
 * (protocol §7, "Validity"). Until the party answers, the old consent keeps counting, up to the
 * expiry.
 */
export const DEFAULT_ASK_AGAIN_LEAD = "P90D";

/**
 * The two periods of a site as {@link GrantExpiry} for a moment (protocol §7, "Validity").
 * Throws a `TypeError` if one of them is not an ISO 8601 duration.
 */
export function grantExpiry(
  periods: { validity?: string | undefined; askAgainLead?: string | undefined },
  now: Date | number,
): GrantExpiry {
  return {
    now,
    validityMs: consentValidityMs(periods.validity),
    askAgainLeadMs: durationSeconds(periods.askAgainLead ?? DEFAULT_ASK_AGAIN_LEAD) * 1000,
  };
}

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
 * True when a party whose consent was given at `givenAt` is to be asked again at `now` although
 * the consent still counts (protocol §7): the validity minus the ask-again lead has passed, and
 * the validity has not.
 */
export function consentAskAgain(
  givenAt: Timestamp,
  now: Date | number,
  validity: string = DEFAULT_CONSENT_VALIDITY,
  askAgainLead: string = DEFAULT_ASK_AGAIN_LEAD,
): boolean {
  return isAskAgainDue(givenAt, grantExpiry({ validity, askAgainLead }, now));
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
  /**
   * True on a `granted` grant when the party is to be asked again now: the consent is within
   * the ask-again lead of its expiry. It still counts.
   */
  askAgain: v.exactOptional(v.literal(true)),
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
  /**
   * The party's latest answer: the policy version it answered, and when. An answer is a
   * `consent` record, or the visitor's answer a `merged` record carries (`answered`).
   */
  answered: v.nullable(v.object({ version: PolicyVersionNumberSchema, at: TimestampSchema })),
  /**
   * The declarations the party was presented with for the policy version `policyVersion`,
   * required ones included, sorted. Empty when no version is in force. A declaration that is
   * in it is not presented again for that version.
   */
  presented: DeclarationIdListSchema,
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
 * party last answered, what it was presented with for the version in force, and the subject
 * digest. Throws a `TypeError` if `subject` is not a subject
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
      ...(grant.askAgain === true ? { askAgain: true as const } : {}),
    };
  }
  const answers = answersOf(events);
  const latest = answers.at(-1);
  const inForce = input.version?.number;
  return {
    subject: input.subject,
    policyVersion: inForce ?? null,
    consentVersion: consentVersion(events),
    digest: await subjectDigest(events.map((event) => event.id)),
    answered: latest ? { version: latest.version, at: latest.at } : null,
    presented: [
      ...new Set(
        answers
          .filter((answer) => answer.version === inForce)
          .flatMap((answer) => answer.presented),
      ),
    ].toSorted(),
    grants,
  };
}

/** One answer of a party: a consent record, or the visitor's answer a merge carries. */
export interface Answer {
  /** The policy version answered. */
  version: number;
  /** When it was answered. */
  at: Timestamp;
  /** The declarations presented for it. */
  presented: readonly DeclarationId[];
  /** The root hash of that policy version, as the record names it. */
  policy: Hash;
}

/**
 * The answers of one party in the order they were given (protocol §7, "Presented"): one for
 * every `consent` record, with what it presented, and one for every `merged` record that carries
 * the visitor's answer. Answers at or before the party's latest completed erasure of everything
 * do not count. If `subject` is given, events of other subjects are ignored; events with the
 * same ID count once.
 */
export function answersOf(events: Iterable<StoredEvent>, subject?: SubjectId): Answer[] {
  const all = [...events].filter((event) => subject === undefined || event.subject === subject);
  // What was erased was never answered: only an answer after the erasure counts.
  const erased = erasurePosition(all);
  const found = new Map<string, Answer & RecordPosition>();
  for (const event of all) {
    const position = { ms: Date.parse(event.occurredAt), id: event.id };
    if (erased && comparePositions(position, erased) <= 0) continue;
    if (event.type === "consent") {
      found.set(event.id, {
        ...position,
        version: event.version,
        at: event.occurredAt,
        presented: event.presented,
        policy: event.policy,
      });
    } else if (event.type === "merged" && event.answered) {
      const { version, at, presented, policy } = event.answered;
      found.set(event.id, { ms: Date.parse(at), id: event.id, version, at, presented, policy });
    }
  }
  return [...found.values()]
    .toSorted(comparePositions)
    .map(({ version, at, presented, policy }) => ({ version, at, presented, policy }));
}

/**
 * The declarations a party was presented with for one policy version (protocol §7,
 * "Presented"), required ones included, sorted: the union over its answers for that version
 * ({@link answersOf}).
 */
export function presentedFor(
  events: Iterable<StoredEvent>,
  version: number,
  subject?: SubjectId,
): DeclarationId[] {
  return [
    ...new Set(
      answersOf(events, subject)
        .filter((answer) => answer.version === version)
        .flatMap((answer) => answer.presented),
    ),
  ].toSorted();
}

/**
 * A consent state as it reads at `expiry.now` (protocol §7, "Validity"): every `granted` grant
 * whose consent was given at least the validity ago becomes `expired`, and every other `granted`
 * grant carries `askAgain` exactly when it is within the ask-again lead of its expiry. The
 * middleware applies it to the state in a cookie, which may have been written long before.
 */
export function refreshConsentState(state: ConsentState, expiry: GrantExpiry): ConsentState {
  const grants: Record<DeclarationId, ConsentGrant> = {};
  for (const [id, grant] of Object.entries(state.grants)) {
    const { askAgain: _askAgain, ...plain } = grant;
    if (plain.state !== "granted" || plain.since === undefined) grants[id] = plain;
    else if (isExpired(plain.since, expiry)) grants[id] = { ...plain, state: "expired" };
    else if (isAskAgainDue(plain.since, expiry)) grants[id] = { ...plain, askAgain: true };
    else grants[id] = plain;
  }
  return { ...state, grants };
}
