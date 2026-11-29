/**
 * Who may record what (legal rules C9 and N2; protocol §8): rules about an event that follow from
 * its type, its subject and actor, and the purpose it names. They hold wherever an event is
 * recorded: in the app, at core's event intake and in the user dashboard.
 */
import type { EventType, Instrument } from "./enums.ts";
import { subjectKind } from "./identifiers.ts";

/** The document every deployment has and nobody is asked to agree to (legal rules N1, N2). */
export const NOTICE_DOCUMENT = "privacy_notice";

/** Why an event must not be recorded although it is well-formed. */
export const RECORD_REFUSALS = [
  /**
   * `granted` for a person by somebody else. Consent is the data subject's own indication (GDPR
   * Art. 4(11)): an organisation's administrator cannot consent for a member.
   */
  "not_the_data_subject",
  /**
   * The event type does not fit the purpose's instrument: `granted` and `withdrawn` are for
   * `consent` purposes, `objected` for `legitimate_interest` and `source_terms`.
   */
  "wrong_instrument",
  /** `accepted` for the privacy notice: a notice is shown, never agreed to. */
  "not_acceptable",
] as const;
/** One of {@link RECORD_REFUSALS}. */
export type RecordRefusal = (typeof RECORD_REFUSALS)[number];

/** The instruments a subject can object to (protocol §8: "no `objected` state"). */
export const OBJECTABLE_INSTRUMENTS: readonly Instrument[] = [
  "legitimate_interest",
  "source_terms",
];

/** True when a purpose with this instrument ends by an objection. */
export function isObjectable(instrument: Instrument): boolean {
  return OBJECTABLE_INSTRUMENTS.includes(instrument);
}

/** What {@link recordRefusal} looks at. */
export interface RecordedAct {
  type: EventType;
  subject: string;
  actor?: string | undefined;
  document?: string | undefined;
}

/**
 * Says why an event must not be recorded, or `null` if nothing speaks against it.
 *
 * - `granted` for a person subject needs that person as the actor (`not_the_data_subject`). An
 *   event without an actor is nobody's indication and is refused as well. Device subjects have no
 *   actor; organisations act through a person with authority.
 * - With the purpose's instrument at hand (`instrument`; pass `undefined` when the purpose is not
 *   in the manifest in force): `granted` and `withdrawn` need `consent`, `objected` needs an
 *   objectable instrument (`wrong_instrument`). Otherwise a later `withdrawn` or `granted` would
 *   undo an objection, because the last event decides (protocol §6).
 * - `accepted` never names the privacy notice (`not_acceptable`).
 */
export function recordRefusal(
  event: RecordedAct,
  instrument?: Instrument | undefined,
): RecordRefusal | null {
  if (event.type === "accepted" && event.document === NOTICE_DOCUMENT) return "not_acceptable";
  if (
    event.type === "granted" &&
    subjectKind(event.subject) === "person" &&
    event.actor !== event.subject
  ) {
    return "not_the_data_subject";
  }
  if (instrument !== undefined) {
    if ((event.type === "granted" || event.type === "withdrawn") && instrument !== "consent") {
      return "wrong_instrument";
    }
    if (event.type === "objected" && !isObjectable(instrument)) return "wrong_instrument";
  }
  return null;
}
