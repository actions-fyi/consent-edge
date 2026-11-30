/**
 * Who may record what (protocol §7): rules about an event that follow from its type, its subject
 * and actor, and the declaration it names. They hold wherever an event is recorded: in the app,
 * in the middleware, at core's event intake and in the user dashboard.
 */
import type { DataOwner, EventType } from "./enums.ts";
import { canConsent } from "./entitlements.ts";
import { subjectKind } from "./identifiers.ts";

/** Why an event must not be recorded although it is well-formed. */
export const RECORD_REFUSALS = [
  /**
   * `granted` or `merged` for a person by somebody else. Consent is the data subject's own
   * indication: an organisation can never consent for a private person.
   */
  "not_the_data_subject",
  /** `granted` for an organisation without an actor: a representative must have acted. */
  "actor_required",
  /** `granted` or `withdrawn` for a required declaration: there is nothing to choose. */
  "not_optional",
  /** The subject's kind cannot consent to a declaration of this owner. */
  "wrong_party_kind",
] as const;
/** One of {@link RECORD_REFUSALS}. */
export type RecordRefusal = (typeof RECORD_REFUSALS)[number];

/** What {@link recordRefusal} looks at. */
export interface RecordedAct {
  type: EventType;
  subject: string;
  actor?: string | undefined;
}

/**
 * Says why an event must not be recorded, or `null` if nothing speaks against it.
 *
 * - `granted` and `merged` for a person subject need that person as the actor
 *   (`not_the_data_subject`). An event without an actor is nobody's indication and is refused as
 *   well. An anonymous visitor has no actor.
 * - `granted` for an organisation needs an actor (`actor_required`). Whether the actor is an
 *   authorised representative is the authority check (`hasRequiredAuthority`).
 * - With the declaration at hand (`declaration`; pass `undefined` when the policy version in
 *   force does not have it): `granted` and `withdrawn` need an optional declaration
 *   (`not_optional`) whose owner the subject's kind can consent for (`wrong_party_kind`).
 */
export function recordRefusal(
  event: RecordedAct,
  declaration?: { optional: boolean; owner: DataOwner } | undefined,
): RecordRefusal | null {
  const kind = subjectKind(event.subject);
  if (
    (event.type === "granted" || event.type === "merged") &&
    kind === "person" &&
    event.actor !== event.subject
  ) {
    return "not_the_data_subject";
  }
  if (event.type === "granted" && kind === "organisation" && event.actor === undefined) {
    return "actor_required";
  }
  if (declaration !== undefined && (event.type === "granted" || event.type === "withdrawn")) {
    if (!declaration.optional) return "not_optional";
    if (kind === undefined || !canConsent(declaration.owner, kind)) return "wrong_party_kind";
  }
  return null;
}
