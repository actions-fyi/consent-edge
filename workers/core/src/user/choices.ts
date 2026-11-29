/**
 * A user's choices: what the user dashboard shows per purpose, and who may change it (legal rules
 * C4, C5, C9).
 */
import { subjectKind } from "@consentedge/schema";
import type { EntitlementsQuery, Purpose } from "@consentedge/schema";
import { INSTRUMENT_DOCUMENTS } from "../entitlements/documents.ts";
import { evaluate, loadEntitlementState } from "../entitlements/evaluate.ts";
import type { UserCaller } from "../env.ts";
import { loadSettings } from "../policy/settings.ts";
import type { Store } from "../store/index.ts";
import { currentVersions, publishedSectionTexts, type Variant } from "./versions.ts";
import type { ChoiceRefusal, ChoicesView, ChoiceView, ObjectionRefusal } from "./types.ts";

export type { ChoiceRefusal, ChoicesView, ChoiceView, ObjectionRefusal } from "./types.ts";

/**
 * Whether the session's actor may grant or withdraw consent to a purpose for the session's
 * subject. Consent is the data subject's own indication (legal rule C9: GDPR Art. 4(11)):
 *
 * - For a purpose whose data belongs to a person, the subject must be the acting person. An
 *   organisation admin cannot consent for a member, and nobody consents for another person.
 * - For a purpose whose data belongs to an organisation, the subject must be an organisation.
 * - The app must have asserted the authority `consent.manage`.
 */
export function choiceRefusal(
  user: UserCaller,
  purpose: Pick<Purpose, "instrument" | "owner">,
): ChoiceRefusal {
  const { sub, sbj, auth } = user.claims;
  if (purpose.instrument !== "consent") return "not_consent";
  if (!auth.includes("consent.manage")) return "missing_authority";
  const kind = subjectKind(sbj);
  if (kind === "device") return "device_subject";
  if (purpose.owner === "person" && sbj !== sub) return "not_the_data_subject";
  if (purpose.owner === "organisation" && kind !== "organisation") return "organisation_required";
  if (kind === "person" && sbj !== sub) return "not_the_data_subject";
  return null;
}

/**
 * Whether the session's actor may object to a purpose for the session's subject (legal rule for
 * `legitimate_interest`: GDPR Art. 21; the same record serves `source_terms`). The rules about
 * who speaks for whom are those of {@link choiceRefusal}; the authority is `privacy.manage`.
 */
export function objectionRefusal(
  user: UserCaller,
  purpose: Pick<Purpose, "instrument" | "owner">,
): Exclude<ObjectionRefusal, "already_objected"> {
  const { sub, sbj, auth } = user.claims;
  if (purpose.instrument !== "legitimate_interest" && purpose.instrument !== "source_terms") {
    return "not_objectable";
  }
  if (!auth.includes("privacy.manage")) return "missing_authority";
  const kind = subjectKind(sbj);
  if (kind === "device") return "device_subject";
  if (purpose.owner === "organisation" && kind !== "organisation") return "organisation_required";
  if (kind === "person" && sbj !== sub) return "not_the_data_subject";
  return null;
}

/** The entitlement query a session stands for. */
export function sessionQuery(user: UserCaller): EntitlementsQuery {
  const { sbj, org } = user.claims;
  return org !== undefined && org !== sbj && subjectKind(sbj) === "person"
    ? { subject: sbj, org }
    : { subject: sbj };
}

/** Reads the session subject's choices with the text in force for the requested variant. */
export async function loadChoices(
  store: Store,
  user: UserCaller,
  variant: Variant,
  now: number,
): Promise<ChoicesView> {
  const query = sessionQuery(user);
  const state = await loadEntitlementState(store, user.app.id, query);
  const decided = evaluate(query, state, now);
  const texts = await publishedSectionTexts(
    store,
    currentVersions(state.published, variant, await loadSettings(store)).values(),
  );
  const decisions = new Map(decided.decisions.map((decision) => [decision.purpose, decision]));
  const purposes = (state.manifest?.manifest.purposes ?? []).map((purpose): ChoiceView => {
    const decision = decisions.get(purpose.id);
    const grant = state.subject.grants.find((candidate) => candidate.purpose === purpose.id);
    const refusal = choiceRefusal(user, purpose);
    const objection: ObjectionRefusal =
      objectionRefusal(user, purpose) ?? (grant?.state === "objected" ? "already_objected" : null);
    return {
      purpose: purpose.id,
      instrument: purpose.instrument,
      class: purpose.class,
      owner: purpose.owner,
      optional: purpose.optional,
      revision: purpose.revision,
      enabled: state.enabled.has(purpose.id),
      entitled: decision?.entitled ?? false,
      reason: decision?.reason ?? "purpose_unknown",
      party: decision?.party ?? null,
      document: INSTRUMENT_DOCUMENTS[purpose.instrument] ?? null,
      grant: grant
        ? {
            state:
              grant.state === "granted" && grant.revision !== purpose.revision
                ? "outdated"
                : grant.state,
            revision: grant.revision,
            occurredAt: grant.occurredAt,
          }
        : null,
      canChange: refusal === null,
      refusal,
      canObject: objection === null,
      objectionRefusal: objection,
      data: purpose.data,
      recipients: purpose.recipients,
      retention: purpose.retention ?? null,
      section: purpose.section ? (texts.get(purpose.section.hash) ?? null) : null,
    };
  });
  return {
    subject: decided.subject,
    ...(decided.org === undefined ? {} : { org: decided.org }),
    manifest: decided.manifest,
    purposes,
    // A consent prompt is shown only to someone who can answer it.
    prompts: decided.prompts.filter(
      (prompt) =>
        prompt.kind !== "consent" ||
        purposes.some((purpose) => purpose.purpose === prompt.purpose && purpose.canChange),
    ),
    evaluatedAt: decided.evaluatedAt,
  };
}
