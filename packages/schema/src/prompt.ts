/**
 * Whether a party must be asked, and for what (protocol §8, "Prompting").
 */
import type { ConsentState } from "./consent.ts";
import type { SubjectKind } from "./enums.ts";
import { canConsent, type OfferedDeclaration } from "./entitlements.ts";
import type { GrantState } from "./grant.ts";
import type { DeclarationId } from "./identifiers.ts";
import { matchesJurisdiction, type Jurisdiction } from "./jurisdiction.ts";
import { isActiveAt, isZoned } from "./zones.ts";

/** Why a party is asked, or not. */
export const PROMPT_REASONS = [
  /** Nothing can be asked or shown here: no declaration to present is active on the path. */
  "nothing_to_ask",
  /** The actor may not consent for the party: a member who is not an authorised representative. */
  "not_authorised",
  /** The party has never answered. */
  "never_asked",
  /** The policy version in force is not the one the party answered last. */
  "new_version",
  /** A consent's validity has run out. */
  "expired",
  /** A consent is within the ask-again lead of its expiry. It still counts. */
  "ask_again",
  /** The party entered a zone with declarations it has not answered for this version. */
  "zone",
  /** A declaration is offered now that was not offered when the party answered. */
  "new_declarations",
  /** The party has answered everything that is active here for this version. */
  "answered",
] as const;
/** One of {@link PROMPT_REASONS}. */
export type PromptReason = (typeof PROMPT_REASONS)[number];

/** Input of {@link promptDecision}. */
export interface PromptInput {
  /** The declarations of the policy version in force. */
  declarations: readonly OfferedDeclaration[];
  /** The number of the policy version in force. */
  policyVersion: number;
  /** The kind of the party that would consent. */
  kind: SubjectKind;
  /**
   * The party's state, refreshed for expiry (`refreshConsentState`); `null` when it has no
   * records. Its `presented` counts only when its `policyVersion` is the version in force.
   */
  state: Pick<ConsentState, "answered" | "grants" | "presented" | "policyVersion"> | null;
  jurisdiction: Jurisdiction;
  /** The declarations Global Privacy Control refuses for the request (`gpcRefused`). */
  refused?: readonly DeclarationId[] | undefined;
  /** False when the actor may not consent for the party. Defaults to true. */
  mayConsent?: boolean;
  /**
   * The path of the request. Only declarations that are active there are presented. Absent:
   * every declaration is active, and no required declaration is presented.
   */
  path?: string | undefined;
}

/** Result of {@link promptDecision}. */
export interface PromptDecision {
  /** True when the consent page must be shown. */
  needed: boolean;
  reason: PromptReason;
  /**
   * The optional declarations to ask for now, sorted: those that are active on the path, apply
   * in the jurisdiction, that the party's kind can consent to, that Global Privacy Control does
   * not refuse, and that the party has not answered. The consent page offers exactly these, all
   * unselected.
   */
  offer: DeclarationId[];
  /**
   * The required declarations to present now, sorted: those with zones that are active on the
   * path, apply in the jurisdiction, and were not presented to the party for this version. The
   * consent page shows them without a box.
   */
  required: DeclarationId[];
  /** `offer` and `required` together, sorted: the `presented` of the consent record. */
  present: DeclarationId[];
  /**
   * The declarations of `present` that have zones, sorted. They interrupt a page inside the
   * zone whatever its route reaches (`routeAction`).
   */
  entry: DeclarationId[];
}

const UNANSWERED_STATES: ReadonlySet<GrantState> = new Set(["none", "outdated", "expired"]);

function ids(list: readonly OfferedDeclaration[]): DeclarationId[] {
  return list.map((declaration) => declaration.id).toSorted();
}

/**
 * Decides whether a party must be asked, and for what (protocol §8). Consent is opt-in
 * everywhere, so asking first is always right; the rules only say when not to ask again. They
 * hold per declaration:
 *
 * 1. Only declarations that are active on the path and apply in the jurisdiction take part.
 * 2. An optional declaration the party's kind can consent to and the signal does not refuse is
 *    **unanswered** when it was not presented to the party for the policy version in force, when
 *    its grant reads `none`, `outdated` or `expired`, or when its grant is to be asked again
 *    (`askAgain`). `offer` lists the unanswered ones.
 * 3. A required declaration takes part only when it has zones and a path is given. It is
 *    presented when it was not presented to the party for the version in force (`required`).
 * 4. If nothing takes part, nothing is asked (`nothing_to_ask`). A member who may not consent for
 *    its organisation is never asked (`not_authorised`). If `offer` and `required` are empty, the
 *    party has answered (`answered`): a declaration presented once for a version is not
 *    presented again, whichever zone.
 * 5. Otherwise the party is asked. The reason is the first that holds: `expired`, `ask_again`,
 *    `never_asked`, `new_version`, `zone` (everything to present has zones), `new_declarations`.
 *
 * A declaration the signal refuses is not in `offer`, so the party is asked only for what is
 * left, and again only when that changes.
 */
export function promptDecision(input: PromptInput): PromptDecision {
  const refused = new Set(input.refused);
  const answered = input.state?.answered ?? null;
  const grants = input.state?.grants ?? {};
  const presented = new Set(
    input.state?.policyVersion === input.policyVersion ? input.state.presented : [],
  );
  const active = input.declarations.filter(
    (declaration) =>
      isActiveAt(declaration, input.path) &&
      matchesJurisdiction(declaration.jurisdiction, input.jurisdiction),
  );
  const eligible = active.filter(
    (declaration) =>
      declaration.optional &&
      canConsent(declaration.owner, input.kind) &&
      !refused.has(declaration.id),
  );
  const zonedRequired = active.filter(
    (declaration) => !declaration.optional && input.path !== undefined && isZoned(declaration),
  );
  const grantOf = (id: DeclarationId) => (Object.hasOwn(grants, id) ? grants[id] : undefined);
  const unanswered = eligible.filter((declaration) => {
    const grant = grantOf(declaration.id);
    return (
      !presented.has(declaration.id) ||
      UNANSWERED_STATES.has(grant?.state ?? "none") ||
      grant?.askAgain === true
    );
  });
  const offer = ids(unanswered);
  const required = ids(zonedRequired.filter((declaration) => !presented.has(declaration.id)));
  const present = [...offer, ...required].toSorted();
  const zoned = new Set(input.declarations.filter(isZoned).map((declaration) => declaration.id));
  const decision = (needed: boolean, reason: PromptReason): PromptDecision => ({
    needed,
    reason,
    offer,
    required,
    present,
    entry: present.filter((id) => zoned.has(id)),
  });
  if (eligible.length === 0 && zonedRequired.length === 0) return decision(false, "nothing_to_ask");
  if (input.mayConsent === false) return decision(false, "not_authorised");
  if (present.length === 0) return decision(false, "answered");

  const offered = offer.map((id) => grantOf(id));
  if (offered.some((grant) => grant?.state === "expired")) return decision(true, "expired");
  if (offered.some((grant) => grant?.askAgain === true)) return decision(true, "ask_again");
  if (answered === null) return decision(true, "never_asked");
  if (answered.version !== input.policyVersion) return decision(true, "new_version");
  return decision(true, present.every((id) => zoned.has(id)) ? "zone" : "new_declarations");
}
