/**
 * Whether a party must be asked, and for what (protocol §8, "Prompting").
 */
import type { ConsentState } from "./consent.ts";
import type { SubjectKind } from "./enums.ts";
import { canConsent, type OfferedDeclaration } from "./entitlements.ts";
import type { DeclarationId } from "./identifiers.ts";
import { matchesJurisdiction, type Jurisdiction } from "./jurisdiction.ts";

/** Why a party is asked, or not. */
export const PROMPT_REASONS = [
  /** Nothing is left to ask: no optional declaration applies, or the signal refuses them all. */
  "nothing_to_ask",
  /** The actor may not consent for the party: a member who is not an authorised representative. */
  "not_authorised",
  /** The party has never answered. */
  "never_asked",
  /** The policy version in force is not the one the party answered. */
  "new_version",
  /** The consent's validity has run out. */
  "expired",
  /** A declaration is offered now that was not offered when the party answered. */
  "new_declarations",
  /** The party has answered this policy version. It is not asked again. */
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
  /** The party's state, refreshed for expiry; `null` when it has no records. */
  state: Pick<ConsentState, "answered" | "grants"> | null;
  jurisdiction: Jurisdiction;
  /** The declarations Global Privacy Control refuses for the request (`gpcRefused`). */
  refused?: readonly DeclarationId[] | undefined;
  /** False when the actor may not consent for the party. Defaults to true. */
  mayConsent?: boolean;
}

/** Result of {@link promptDecision}. */
export interface PromptDecision {
  /** True when the consent page must be shown. */
  needed: boolean;
  reason: PromptReason;
  /**
   * What remains to ask for, sorted: the optional declarations that apply in the jurisdiction,
   * that the party's kind can consent to, and that Global Privacy Control does not refuse. The
   * consent page offers exactly these, all unselected.
   */
  offer: DeclarationId[];
}

/**
 * Decides whether a party must be asked (protocol §8). Consent is opt-in everywhere, so asking
 * first is always right; the rules only say when not to ask again:
 *
 * 1. `offer` is what remains to ask for. If it is empty, nothing is asked.
 * 2. If a declaration in `offer` reads `none`, `outdated` or `expired`, the party is asked:
 *    `expired`, `never_asked`, `new_version` or `new_declarations`, in this order of precedence.
 * 3. Otherwise, if the party answered another policy version than the one in force, it is asked
 *    again, whatever it answered before (`new_version`).
 * 4. Otherwise it is not asked: a party is never asked twice for the same policy version.
 *
 * A declaration the signal refuses is not in `offer`, so the party is asked only for what is
 * left, and again only when that changes.
 */
export function promptDecision(input: PromptInput): PromptDecision {
  const refused = new Set(input.refused);
  const offer = input.declarations
    .filter(
      (declaration) =>
        declaration.optional &&
        canConsent(declaration.owner, input.kind) &&
        matchesJurisdiction(declaration.jurisdiction, input.jurisdiction) &&
        !refused.has(declaration.id),
    )
    .map((declaration) => declaration.id)
    .toSorted();
  const decision = (needed: boolean, reason: PromptReason): PromptDecision => ({
    needed,
    reason,
    offer,
  });
  if (offer.length === 0) return decision(false, "nothing_to_ask");
  if (input.mayConsent === false) return decision(false, "not_authorised");

  const answered = input.state?.answered ?? null;
  const grants = input.state?.grants ?? {};
  const states = new Set(
    offer.map((id) => (Object.hasOwn(grants, id) ? grants[id]?.state : undefined) ?? "none"),
  );
  if (states.has("expired")) return decision(true, "expired");
  if (states.has("none") || states.has("outdated")) {
    if (answered === null) return decision(true, "never_asked");
    return decision(
      true,
      answered.version === input.policyVersion ? "new_declarations" : "new_version",
    );
  }
  if (answered !== null && answered.version !== input.policyVersion) {
    return decision(true, "new_version");
  }
  return decision(false, "answered");
}
