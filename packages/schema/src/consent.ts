/**
 * The consent state of one party: its consent version, its grants and what it is entitled to
 * (protocol §7, "Consent version"; §8).
 */
import * as v from "valibot";
import { decideAll, type EntitlementParty } from "./entitlements.ts";
import { isConsentEvent, type StoredEvent } from "./events.ts";
import { computeGrant, GrantStateSchema, type GrantState } from "./grant.ts";
import { HashSchema } from "./hash.ts";
import {
  declarationPurpose,
  DeclarationIdSchema,
  subjectKind,
  SubjectSchema,
  type DeclarationId,
  type SubjectId,
} from "./identifiers.ts";
import { PolicyVersionNumberSchema, type PolicyVersion } from "./policy-version.ts";
import { subjectDigest } from "./sync.ts";

/**
 * The consent version of a party (protocol §7): the number of its `granted`, `withdrawn` and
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
  /** The revision the deciding event names. Absent when `state` is `none`. */
  revision: v.exactOptional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
});

/**
 * Valibot schema for the consent state of one party (protocol §7, §8). It is what the visitor
 * cookie and the consent header carry and what core answers.
 */
export const ConsentStateSchema = v.object({
  subject: SubjectSchema,
  /** The number of the policy version in force the state was computed against; `null` if none. */
  policyVersion: v.nullable(PolicyVersionNumberSchema),
  /** The party's consent version ({@link consentVersion}). */
  consentVersion: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  /**
   * The subject digest over all the party's event IDs (protocol §9), for validation. Present
   * when the issuer holds the records. The middleware leaves it out once it has added events
   * core has not confirmed.
   */
  digest: v.exactOptional(HashSchema),
  /** The grant of every optional declaration of the version in force. */
  grants: v.record(DeclarationIdSchema, ConsentGrantSchema),
  /** The declarations the party is entitled to, required ones included, sorted. */
  entitled: v.array(DeclarationIdSchema),
});
/** The consent state of one party. */
export type ConsentState = v.InferOutput<typeof ConsentStateSchema>;

/** Input of {@link computeConsentState}. */
export interface ConsentStateInput {
  subject: SubjectId;
  /** Events of the party. Events of other subjects are ignored. */
  events: Iterable<StoredEvent>;
  /** The policy version in force; `null` when none is. */
  version: Pick<PolicyVersion, "app" | "number" | "declarations"> | null;
  /** Skew window in milliseconds (protocol §7). */
  skewWindowMs?: number;
}

/**
 * Computes the consent state of one party from its events and the policy version in force
 * (protocol §7, §8): the grant of each optional declaration, the entitled declarations, the
 * consent version and the subject digest. Throws a `TypeError` if `subject` is not a subject ID.
 */
export async function computeConsentState(input: ConsentStateInput): Promise<ConsentState> {
  const kind = subjectKind(input.subject);
  if (kind === undefined) throw new TypeError("Not a subject ID");
  const events = [...input.events].filter((event) => event.subject === input.subject);
  const grants: Record<DeclarationId, { state: GrantState; revision?: number }> = {};
  const declarations = input.version?.declarations ?? [];
  for (const declaration of declarations) {
    if (!declaration.optional || !input.version) continue;
    const grant = computeGrant(events, {
      purpose: declarationPurpose(input.version.app, declaration.id),
      currentRevision: declaration.revision,
      ...(input.skewWindowMs === undefined ? {} : { skewWindowMs: input.skewWindowMs }),
    });
    grants[declaration.id] =
      grant.revision === undefined
        ? { state: grant.state }
        : { state: grant.state, revision: grant.revision };
  }
  const party: EntitlementParty = { kind, grants };
  return {
    subject: input.subject,
    policyVersion: input.version?.number ?? null,
    consentVersion: consentVersion(events),
    digest: await subjectDigest(events.map((event) => event.id)),
    grants,
    entitled: decideAll(declarations, party)
      .filter((decision) => decision.entitled)
      .map((decision) => decision.declaration),
  };
}
