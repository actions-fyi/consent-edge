/**
 * Entitlements: the decision whether a declaration may run for a party now (protocol §8).
 */
import type { DeclarationDefinition } from "./declaration.ts";
import type { DataOwner, SubjectKind } from "./enums.ts";
import type { GrantState } from "./grant.ts";
import type { DeclarationId } from "./identifiers.ts";
import { matchesJurisdiction, type Jurisdiction } from "./jurisdiction.ts";
import { isActiveAt, isZoned, type ZonePattern } from "./zones.ts";

/** Why {@link entitled} decided as it did. */
export const ENTITLEMENT_REASONS = [
  /** Entitled: every condition holds. */
  "ok",
  /** The policy version in force does not have the declaration. */
  "declaration_not_offered",
  /** The declaration does not apply in the party's jurisdiction: the feature is not available. */
  "not_in_jurisdiction",
  /** The request's path is in none of the declaration's zones. */
  "outside_zone",
  /** A required declaration with zones was not presented to the party yet. */
  "not_presented",
  /** The party's kind cannot consent to a declaration of this owner. */
  "wrong_party_kind",
  /** Global Privacy Control refuses the declaration's category. */
  "gpc_refused",
  /** There is no record for the declaration. */
  "consent_missing",
  /** The party was asked and did not allow it. */
  "consent_declined",
  /** The grant is for another revision. */
  "consent_outdated",
  /** The consent's validity has run out. */
  "consent_expired",
  /** The grant was withdrawn. */
  "consent_withdrawn",
  /** A declaration this one depends on is not entitled. */
  "dependency_not_entitled",
] as const;
/** One of {@link ENTITLEMENT_REASONS}. */
export type EntitlementReason = (typeof ENTITLEMENT_REASONS)[number];

/**
 * What a decision needs to know of a declaration. A declaration snapshot has it. Absent `zones`
 * mean none: the declaration is active on the whole site.
 */
export type OfferedDeclaration = Pick<
  DeclarationDefinition,
  "id" | "revision" | "optional" | "owner" | "dependsOn" | "jurisdiction"
> & { zones?: readonly ZonePattern[] | undefined };

/** The one party a decision is about. */
export interface EntitlementParty {
  /**
   * The kind of the party: the owner side of the check. For a member acting for an organisation
   * it is `organisation`, and the grants are the organisation's.
   */
  kind: SubjectKind;
  /**
   * The party's grant per declaration (`computeGrant`, or the `grants` of a consent state). A
   * declaration that is not named reads `none`. A `granted` state must also name the
   * declaration's current revision.
   */
  grants: Readonly<
    Record<DeclarationId, { state: GrantState; revision?: number | undefined } | undefined>
  >;
  /**
   * The declarations the party was presented with for the policy version in force (the
   * `presented` of its consent state, when that state is for this version). Absent means none.
   */
  presented?: readonly DeclarationId[] | undefined;
}

/** What every decision of a request shares. */
export interface EntitlementContext {
  /** The declarations of the policy version in force; empty when none is. */
  declarations: readonly OfferedDeclaration[];
  /** The party; `null` for a request that names nobody and carries no visitor cookie. */
  party: EntitlementParty | null;
  /** The visitor's jurisdiction (`resolveJurisdiction`). */
  jurisdiction: Jurisdiction;
  /** The declarations Global Privacy Control refuses for the request (`gpcRefused`). */
  refused?: readonly DeclarationId[] | undefined;
  /**
   * The path of the request. A declaration with zones is entitled only on a path inside them.
   * Absent: the decision is about the site as a whole, and zones do not limit it.
   */
  path?: string | undefined;
}

/** Input of {@link entitled}. */
export interface EntitlementInput extends EntitlementContext {
  /** The declaration the decision is for. */
  declaration: DeclarationId;
}

/** Result of {@link entitled}. */
export interface EntitlementDecision {
  declaration: DeclarationId;
  entitled: boolean;
  reason: EntitlementReason;
  /** The dependency that is not entitled, for `dependency_not_entitled`. */
  dependency?: DeclarationId;
}

/**
 * True when a party of this kind can consent to a declaration of this owner (protocol §8):
 * a person and an anonymous visitor for a person's data, an organisation for an organisation's
 * data, nobody for public data.
 */
export function canConsent(owner: DataOwner, kind: SubjectKind): boolean {
  if (owner === "person") return kind === "person" || kind === "device";
  return owner === "organisation" && kind === "organisation";
}

const STATE_REASONS: Readonly<Record<Exclude<GrantState, "granted">, EntitlementReason>> = {
  none: "consent_missing",
  declined: "consent_declined",
  outdated: "consent_outdated",
  expired: "consent_expired",
  withdrawn: "consent_withdrawn",
};

function own(declaration: OfferedDeclaration, context: EntitlementContext): EntitlementReason {
  if (!matchesJurisdiction(declaration.jurisdiction, context.jurisdiction)) {
    return "not_in_jurisdiction";
  }
  if (!isActiveAt(declaration, context.path)) return "outside_zone";
  const { party } = context;
  if (!declaration.optional) {
    if (!isZoned(declaration)) return "ok";
    return party?.presented?.includes(declaration.id) ? "ok" : "not_presented";
  }
  if (!party) return "consent_missing";
  if (!canConsent(declaration.owner, party.kind)) return "wrong_party_kind";
  if (context.refused?.includes(declaration.id)) return "gpc_refused";
  const grant = Object.hasOwn(party.grants, declaration.id)
    ? party.grants[declaration.id]
    : undefined;
  const state = grant?.state ?? "none";
  if (state !== "granted") return STATE_REASONS[state];
  return grant?.revision === declaration.revision ? "ok" : "consent_outdated";
}

function decide(
  byId: ReadonlyMap<DeclarationId, OfferedDeclaration>,
  id: DeclarationId,
  context: EntitlementContext,
  path: ReadonlySet<DeclarationId>,
): EntitlementDecision {
  const declaration = byId.get(id);
  if (!declaration) return { declaration: id, entitled: false, reason: "declaration_not_offered" };
  const reason = own(declaration, context);
  if (reason !== "ok") return { declaration: id, entitled: false, reason };
  const next = new Set(path).add(id);
  for (const dependency of declaration.dependsOn.toSorted()) {
    // A cycle is a fault of the policy (`validatePolicy`); it never entitles.
    if (next.has(dependency) || !decide(byId, dependency, context, next).entitled) {
      return { declaration: id, entitled: false, reason: "dependency_not_entitled", dependency };
    }
  }
  return { declaration: id, entitled: true, reason: "ok" };
}

function index(context: EntitlementContext): Map<DeclarationId, OfferedDeclaration> {
  return new Map(context.declarations.map((declaration) => [declaration.id, declaration]));
}

/**
 * Decides whether a declaration may run for one party now (protocol §8). It takes resolved
 * state, not events. Consent is opt-in everywhere. In order:
 *
 * 1. The policy version in force must have the declaration (`declaration_not_offered`).
 * 2. The declaration's jurisdiction must cover the party's (`not_in_jurisdiction`), and, when the
 *    context names a path, one of the declaration's zones must match it (`outside_zone`).
 * 3. A required declaration needs no consent; one with zones must have been presented to the
 *    party for the version in force (`not_presented`). An optional one needs a party (`consent_missing`)
 *    of a kind that can consent for the declaration's owner ({@link canConsent};
 *    `wrong_party_kind`), must not be refused by Global Privacy Control (`gpc_refused`), and
 *    needs the party's grant at the declaration's current revision (`consent_missing`,
 *    `consent_declined`, `consent_outdated`, `consent_expired`, `consent_withdrawn`).
 * 4. Every declaration it depends on must be entitled for the same party, by the same rules
 *    (`dependency_not_entitled`, naming the first failing dependency in ID order).
 */
export function entitled(input: EntitlementInput): EntitlementDecision {
  return decide(index(input), input.declaration, input, new Set());
}

/** The decisions for every declaration of the version in force, sorted by ID (protocol §8). */
export function decideAll(context: EntitlementContext): EntitlementDecision[] {
  const byId = index(context);
  return [...byId.keys()].toSorted().map((id) => decide(byId, id, context, new Set()));
}

/** The declarations a party is entitled to, sorted by ID (protocol §8). */
export function entitledDeclarations(context: EntitlementContext): DeclarationId[] {
  return decideAll(context)
    .filter((decision) => decision.entitled)
    .map((decision) => decision.declaration);
}

/**
 * The declarations a party is entitled to somewhere on the site, sorted by ID: the decision
 * without a path, so that zones do not limit it. It says what must not be expired when the party
 * is outside a zone (protocol §12, "Cookies and storage").
 */
export function entitledAnywhere(context: EntitlementContext): DeclarationId[] {
  return entitledDeclarations({ ...context, path: undefined });
}
