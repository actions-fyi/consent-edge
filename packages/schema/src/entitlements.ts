/**
 * Entitlements: the decision whether a purpose may run for a subject now (protocol §8).
 */
import type { Instrument, SubjectKind } from "./enums.ts";
import type { GrantState } from "./grant.ts";
import type { PurposeId } from "./identifiers.ts";

/** Why {@link entitled} decided as it did. */
export const ENTITLEMENT_REASONS = [
  /** Entitled: every condition holds. */
  "ok",
  /** The purpose is not in the published manifest. */
  "purpose_unknown",
  /** The deployment has not enabled the purpose. */
  "purpose_disabled",
  /** `consent`: there is no grant. */
  "consent_missing",
  /** `consent`: the grant is for another revision. */
  "consent_outdated",
  /** `consent`: the grant was withdrawn, or the subject objected. */
  "consent_withdrawn",
  /** `contract`: the terms were never accepted. */
  "terms_not_accepted",
  /** `contract`: the terms were accepted at another revision. */
  "terms_outdated",
  /** `legitimate_interest`, `source_terms`: the state is `objected`. */
  "objected",
  /** `processor_agreement`, `confidentiality_terms`: no organisation is involved. */
  "organisation_required",
  /** `processor_agreement`, `confidentiality_terms`: the organisation never accepted. */
  "organisation_not_accepted",
  /** `processor_agreement`, `confidentiality_terms`: accepted at another revision. */
  "organisation_acceptance_outdated",
] as const;
/** One of {@link ENTITLEMENT_REASONS}. */
export type EntitlementReason = (typeof ENTITLEMENT_REASONS)[number];

/** What is known about one party (the subject, or the organisation it acts within). */
export interface PartyState {
  /**
   * The party's grant for the purpose, from `computeGrant`. Absent means `none`. For `consent`,
   * a `granted` state must also name the purpose's current revision.
   */
  grant?: { state: GrantState; revision?: number | undefined } | undefined;
  /**
   * The revision at which the party accepted the document that covers the purpose (from
   * `computeAcceptance`); `null` or absent if it never did.
   */
  acceptedRevision?: number | null | undefined;
}

/** Input of {@link entitled}. */
export interface EntitlementInput {
  /** The purpose as the published manifest declares it; `null` if it is not in the manifest. */
  purpose: { id: PurposeId; instrument: Instrument; revision: number } | null;
  /** Whether the deployment has the purpose enabled. */
  enabled: boolean;
  /**
   * The current revision of the document that covers the purpose. Needed for `contract`,
   * `processor_agreement` and `confidentiality_terms`; without it, acceptance cannot hold.
   */
  documentRevision?: number | undefined;
  /** The subject the decision is for. */
  subject: PartyState & { kind: SubjectKind };
  /** The organisation, when the subject is a person acting within one. */
  organisation?: PartyState | undefined;
}

/** Result of {@link entitled}. */
export interface EntitlementDecision {
  entitled: boolean;
  reason: EntitlementReason;
  /** Whose condition failed, when `entitled` is false because of an instrument's condition. */
  party?: "subject" | "organisation";
}

type Verdict = EntitlementReason;

function consent(party: PartyState, revision: number): Verdict {
  const state = party.grant?.state ?? "none";
  switch (state) {
    case "granted":
      return party.grant?.revision === revision ? "ok" : "consent_outdated";
    case "outdated":
      return "consent_outdated";
    case "withdrawn":
    case "objected":
      return "consent_withdrawn";
    default:
      return "consent_missing";
  }
}

function accepted(
  party: PartyState,
  documentRevision: number | undefined,
  missing: Verdict,
  outdated: Verdict,
): Verdict {
  if (party.acceptedRevision === undefined || party.acceptedRevision === null) return missing;
  return party.acceptedRevision === documentRevision ? "ok" : outdated;
}

function condition(instrument: Instrument, party: PartyState, input: EntitlementInput): Verdict {
  switch (instrument) {
    case "consent":
      return consent(party, input.purpose?.revision ?? Number.NaN);
    case "contract":
      return accepted(party, input.documentRevision, "terms_not_accepted", "terms_outdated");
    case "legitimate_interest":
    case "source_terms":
      return party.grant?.state === "objected" ? "objected" : "ok";
    case "legal_obligation":
      return "ok";
    case "processor_agreement":
    case "confidentiality_terms":
      return accepted(
        party,
        input.documentRevision,
        "organisation_not_accepted",
        "organisation_acceptance_outdated",
      );
  }
}

/**
 * Decides whether a purpose may run for a subject now (protocol §8).
 *
 * In order: the purpose must be in the published manifest; the deployment must have it enabled;
 * the instrument's condition must hold:
 *
 * - `consent`: the grant is `granted` at the purpose's current revision.
 * - `contract`: the terms were accepted at the document's current revision.
 * - `legitimate_interest`, `source_terms`: the state is not `objected`.
 * - `processor_agreement`, `confidentiality_terms`: the organisation accepted the document at
 *   its current revision. The organisation is the subject itself if it is one, otherwise
 *   `input.organisation`; without either the reason is `organisation_required`.
 * - `legal_obligation`: always.
 *
 * For a person acting within an organisation (`input.organisation` given), the instrument's
 * condition is evaluated for the organisation and for the person, and both must hold. The
 * organisation is evaluated first. For the two instruments whose condition is about the
 * organisation only, it is evaluated once.
 */
export function entitled(input: EntitlementInput): EntitlementDecision {
  if (!input.purpose) return { entitled: false, reason: "purpose_unknown" };
  if (!input.enabled) return { entitled: false, reason: "purpose_disabled" };
  const { instrument } = input.purpose;
  const subjectIsOrganisation = input.subject.kind === "organisation";

  if (instrument === "processor_agreement" || instrument === "confidentiality_terms") {
    const organisation = subjectIsOrganisation ? input.subject : input.organisation;
    if (!organisation) return { entitled: false, reason: "organisation_required" };
    const verdict = condition(instrument, organisation, input);
    return verdict === "ok"
      ? { entitled: true, reason: "ok" }
      : {
          entitled: false,
          reason: verdict,
          party: subjectIsOrganisation ? "subject" : "organisation",
        };
  }

  if (input.organisation && !subjectIsOrganisation) {
    const verdict = condition(instrument, input.organisation, input);
    if (verdict !== "ok") return { entitled: false, reason: verdict, party: "organisation" };
  }
  const verdict = condition(instrument, input.subject, input);
  return verdict === "ok"
    ? { entitled: true, reason: "ok" }
    : { entitled: false, reason: verdict, party: "subject" };
}
