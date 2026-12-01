/**
 * Who may record what (protocol §7): rules about an event that follow from its type, its origin,
 * its subject and actor, and the declarations it names. They hold wherever an event is recorded:
 * in the middleware, at core's intake and in the user dashboard.
 */
import type { DataOwner, EventType, Origin } from "./enums.ts";
import { canConsent } from "./entitlements.ts";
import { subjectKind } from "./identifiers.ts";

/** Why an event must not be recorded although it is well-formed. */
export const RECORD_REFUSALS = [
  /**
   * `consent` or `merged` recorded by an app. Consent is given on a page of the middleware or
   * of core, which records the proof; an app cannot record one.
   */
  "origin_not_allowed",
  /**
   * `consent` or `merged` for a person by somebody else. Consent is the data subject's own
   * indication: an organisation can never consent for a private person.
   */
  "not_the_data_subject",
  /** `consent` for an organisation without an actor: a representative must have acted. */
  "actor_required",
  /** `consent` or `withdrawn` names a declaration the policy version in force does not have. */
  "unknown_declaration",
  /** `consent` or `withdrawn` names a required declaration: there is nothing to choose. */
  "not_optional",
  /** The subject's kind cannot consent to a declaration of this owner. */
  "wrong_party_kind",
  /** `consent` presented an optional declaration without offering it. */
  "presented_not_offered",
] as const;
/** One of {@link RECORD_REFUSALS}. */
export type RecordRefusal = (typeof RECORD_REFUSALS)[number];

/** What {@link recordRefusal} looks at. */
export interface RecordedAct {
  type: EventType;
  origin: Origin;
  subject: string;
  actor?: string | undefined;
  /** The declarations a `consent` offers. */
  offered?: Readonly<Record<string, unknown>> | undefined;
  /** The declarations a `consent` presented. */
  presented?: readonly string[] | undefined;
  /** The declarations a `withdrawn` lists. */
  declarations?: readonly string[] | undefined;
}

/**
 * Says why an event must not be recorded, or `null` if nothing speaks against it.
 *
 * - `consent` and `merged` have the origin `gate` or `core` (`origin_not_allowed`).
 * - `consent` and `merged` for a person subject need that person as the actor
 *   (`not_the_data_subject`). An anonymous visitor has no actor.
 * - `consent` for an organisation needs an actor (`actor_required`). Whether the actor is an
 *   authorised representative is the authority check (`hasRequiredAuthority`).
 * - With the declarations of the policy version in force at hand (`declarations`): every
 *   declaration a `consent` offers or a `withdrawn` lists must be one of them
 *   (`unknown_declaration`), optional (`not_optional`), and of an owner the subject's kind can
 *   consent for (`wrong_party_kind`). Every declaration a `consent` presented must be one of
 *   them (`unknown_declaration`), and an optional one it presented must be offered
 *   (`presented_not_offered`): an optional declaration is never shown without its box. For a
 *   `consent` the caller passes the declarations of the version the record names.
 */
export function recordRefusal(
  event: RecordedAct,
  declarations?: readonly { id: string; optional: boolean; owner: DataOwner }[] | undefined,
): RecordRefusal | null {
  const kind = subjectKind(event.subject);
  const consenting = event.type === "consent" || event.type === "merged";
  if (consenting && event.origin === "app") return "origin_not_allowed";
  if (consenting && kind === "person" && event.actor !== event.subject) {
    return "not_the_data_subject";
  }
  if (event.type === "consent" && kind === "organisation" && event.actor === undefined) {
    return "actor_required";
  }
  if (declarations !== undefined && (event.type === "consent" || event.type === "withdrawn")) {
    const named =
      event.type === "consent" ? Object.keys(event.offered ?? {}) : (event.declarations ?? []);
    for (const id of named.toSorted()) {
      const declaration = declarations.find((entry) => entry.id === id);
      if (!declaration) return "unknown_declaration";
      if (!declaration.optional) return "not_optional";
      if (kind === undefined || !canConsent(declaration.owner, kind)) return "wrong_party_kind";
    }
    const offered = event.offered ?? {};
    for (const id of event.type === "consent" ? (event.presented ?? []).toSorted() : []) {
      const declaration = declarations.find((entry) => entry.id === id);
      if (!declaration) return "unknown_declaration";
      if (declaration.optional && !Object.hasOwn(offered, id)) return "presented_not_offered";
    }
  }
  return null;
}
