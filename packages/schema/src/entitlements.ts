/**
 * Entitlements: the decision whether a declaration may run for a party now (protocol §8).
 */
import type { DeclarationDefinition } from "./declaration.ts";
import type { DataOwner, SubjectKind } from "./enums.ts";
import type { GrantState } from "./grant.ts";
import type { DeclarationId } from "./identifiers.ts";

/** Why {@link entitled} decided as it did. */
export const ENTITLEMENT_REASONS = [
  /** Entitled: every condition holds. */
  "ok",
  /** The policy version in force does not have the declaration. */
  "declaration_not_offered",
  /** The party's kind cannot consent to a declaration of this owner. */
  "wrong_party_kind",
  /** There is no grant. */
  "consent_missing",
  /** The grant is for another revision. */
  "consent_outdated",
  /** The grant was withdrawn. */
  "consent_withdrawn",
  /** A declaration this one depends on is not entitled. */
  "dependency_not_entitled",
] as const;
/** One of {@link ENTITLEMENT_REASONS}. */
export type EntitlementReason = (typeof ENTITLEMENT_REASONS)[number];

/** What a decision needs to know of a declaration. A declaration snapshot has it. */
export type OfferedDeclaration = Pick<
  DeclarationDefinition,
  "id" | "revision" | "optional" | "owner" | "dependsOn"
>;

/** The one party a decision is about. */
export interface EntitlementParty {
  kind: SubjectKind;
  /**
   * The party's grant per declaration (`computeGrant`). A declaration that is not named reads
   * `none`. A `granted` state must also name the declaration's current revision.
   */
  grants: Readonly<
    Record<DeclarationId, { state: GrantState; revision?: number | undefined } | undefined>
  >;
}

/** Input of {@link entitled}. */
export interface EntitlementInput {
  /** The declarations of the policy version in force; empty when none is. */
  declarations: readonly OfferedDeclaration[];
  /** The declaration the decision is for. */
  declaration: DeclarationId;
  /** The party; `null` for a request that names nobody and carries no visitor cookie. */
  party: EntitlementParty | null;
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

function own(declaration: OfferedDeclaration, party: EntitlementParty | null): EntitlementReason {
  if (!declaration.optional) return "ok";
  if (!party) return "consent_missing";
  if (!canConsent(declaration.owner, party.kind)) return "wrong_party_kind";
  const grant = Object.hasOwn(party.grants, declaration.id)
    ? party.grants[declaration.id]
    : undefined;
  switch (grant?.state ?? "none") {
    case "granted":
      return grant?.revision === declaration.revision ? "ok" : "consent_outdated";
    case "outdated":
      return "consent_outdated";
    case "withdrawn":
      return "consent_withdrawn";
    default:
      return "consent_missing";
  }
}

function decide(
  byId: ReadonlyMap<DeclarationId, OfferedDeclaration>,
  id: DeclarationId,
  party: EntitlementParty | null,
  path: ReadonlySet<DeclarationId>,
): EntitlementDecision {
  const declaration = byId.get(id);
  if (!declaration) return { declaration: id, entitled: false, reason: "declaration_not_offered" };
  const reason = own(declaration, party);
  if (reason !== "ok") return { declaration: id, entitled: false, reason };
  const next = new Set(path).add(id);
  for (const dependency of declaration.dependsOn.toSorted()) {
    // A cycle is a fault of the policy (`validatePolicy`); it never entitles.
    if (next.has(dependency) || !decide(byId, dependency, party, next).entitled) {
      return { declaration: id, entitled: false, reason: "dependency_not_entitled", dependency };
    }
  }
  return { declaration: id, entitled: true, reason: "ok" };
}

/**
 * Decides whether a declaration may run for one party now (protocol §8). It takes resolved
 * state, not events. In order:
 *
 * 1. The policy version in force must have the declaration (`declaration_not_offered`).
 * 2. A required declaration needs no consent. An optional one needs the party's grant at the
 *    declaration's current revision (`consent_missing`, `consent_outdated`,
 *    `consent_withdrawn`), and the party must be of the kind that can consent for the
 *    declaration's owner ({@link canConsent}; `wrong_party_kind`).
 * 3. Every declaration it depends on must be entitled for the same party, by the same rules
 *    (`dependency_not_entitled`, naming the first failing dependency in ID order).
 */
export function entitled(input: EntitlementInput): EntitlementDecision {
  const byId = new Map(input.declarations.map((declaration) => [declaration.id, declaration]));
  return decide(byId, input.declaration, input.party, new Set());
}

/** The decisions for every declaration of the version in force, sorted by ID (protocol §8). */
export function decideAll(
  declarations: readonly OfferedDeclaration[],
  party: EntitlementParty | null,
): EntitlementDecision[] {
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  return [...byId.keys()].toSorted().map((id) => decide(byId, id, party, new Set()));
}

/** The declarations a party is entitled to, sorted by ID (protocol §8). */
export function entitledDeclarations(
  declarations: readonly OfferedDeclaration[],
  party: EntitlementParty | null,
): DeclarationId[] {
  return decideAll(declarations, party)
    .filter((decision) => decision.entitled)
    .map((decision) => decision.declaration);
}
