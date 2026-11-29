/**
 * Entitlement checks from the app's local state (protocol §8). Nothing here calls core.
 */
import { entitled, subjectKind, type PurposeId, type SubjectId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { ConfigurationError, type DecisionReason } from "./errors.ts";
import { loadParties, partyState, type Party } from "./state/party.ts";
import {
  documentRevision,
  loadSnapshot,
  purposeEnabled,
  reconciliationOverdue,
  type Snapshot,
} from "./state/snapshot.ts";

/** Options of an entitlement check. */
export interface CheckOptions {
  /** The organisation the person acts within. Both parties' conditions must then hold. */
  org?: SubjectId | undefined;
}

/** The decision on one purpose for one subject. */
export interface Decision {
  purpose: PurposeId;
  entitled: boolean;
  /** `ok`, a reason of the protocol's `entitled` function, or `reconciliation_overdue`. */
  reason: DecisionReason;
  /** Whose condition failed, when an instrument's condition did. */
  party?: "subject" | "organisation";
}

/** The decision on one feature: entitled when all of its purposes are (glossary: Feature). */
export interface FeatureDecision {
  feature: string;
  entitled: boolean;
  /** `false` when the published manifest has no such feature. */
  known: boolean;
  /** The decisions on the feature's purposes. */
  purposes: Decision[];
}

/** The subject of a check and, if it acts within one, its organisation. */
export interface Parties {
  subject: Party;
  organisation?: Party | undefined;
}

/** Checks the subject and organisation IDs of a call and loads their local state. */
export async function loadCheckParties(
  ctx: Context,
  subject: SubjectId,
  options: CheckOptions = {},
): Promise<Parties> {
  const kind = subjectKind(subject);
  if (kind === undefined) throw new ConfigurationError("Not a subject ID");
  if (options.org !== undefined && subjectKind(options.org) !== "organisation") {
    throw new ConfigurationError("org must be an organisation subject");
  }
  const org = kind === "organisation" ? undefined : options.org;
  const [first, second] = await loadParties(ctx, org === undefined ? [subject] : [subject, org]);
  if (!first) throw new ConfigurationError("Not a subject ID");
  return { subject: first, organisation: second };
}

/**
 * Decides one purpose from loaded state. Pure.
 *
 * A purpose that is not in the published manifest is off, and so is one the deployment has not
 * enabled: core reports the enabled purposes with the published manifest, and the app's
 * `disabledPurposes` option can switch off more. A consent-based purpose is off once the
 * app has not reconciled with core for longer than the configured limit (legal mapping C7);
 * purposes on other instruments continue. Everything else is the protocol's `entitled` function.
 */
export function evaluate(
  ctx: Context,
  snapshot: Snapshot,
  parties: Parties,
  purposeId: PurposeId,
): Decision {
  const purpose = snapshot.purposes.get(purposeId) ?? null;
  const enabled = purpose !== null && purposeEnabled(ctx, snapshot, purpose);
  if (purpose && enabled && purpose.instrument === "consent") {
    if (reconciliationOverdue(ctx, snapshot)) {
      return { purpose: purposeId, entitled: false, reason: "reconciliation_overdue" };
    }
  }
  const document = purpose ? ctx.instrumentDocuments[purpose.instrument] : undefined;
  const revision = document === undefined ? undefined : documentRevision(snapshot, document);
  const kind = subjectKind(parties.subject.subject) ?? "person";
  const decision = entitled({
    purpose: purpose && {
      id: purpose.id,
      instrument: purpose.instrument,
      revision: purpose.revision,
    },
    enabled,
    documentRevision: revision,
    subject: {
      kind,
      ...(purpose ? partyState(parties.subject, purpose, document, revision) : {}),
    },
    organisation:
      purpose && parties.organisation
        ? partyState(parties.organisation, purpose, document, revision)
        : undefined,
  });
  return { purpose: purposeId, ...decision };
}

/** Decides one purpose for a subject (protocol §8). */
export async function decide(
  ctx: Context,
  subject: SubjectId,
  purpose: PurposeId,
  options: CheckOptions = {},
): Promise<Decision> {
  const [snapshot, parties] = await Promise.all([
    loadSnapshot(ctx),
    loadCheckParties(ctx, subject, options),
  ]);
  return evaluate(ctx, snapshot, parties, purpose);
}

/** Decides every purpose of the published manifest for a subject. */
export async function decideAll(
  ctx: Context,
  subject: SubjectId,
  options: CheckOptions = {},
): Promise<Decision[]> {
  const [snapshot, parties] = await Promise.all([
    loadSnapshot(ctx),
    loadCheckParties(ctx, subject, options),
  ]);
  return [...snapshot.purposes.keys()].map((purpose) => evaluate(ctx, snapshot, parties, purpose));
}

/** Decides a feature for a subject: all of its purposes must be entitled. */
export async function decideFeature(
  ctx: Context,
  subject: SubjectId,
  feature: string,
  options: CheckOptions = {},
): Promise<FeatureDecision> {
  const [snapshot, parties] = await Promise.all([
    loadSnapshot(ctx),
    loadCheckParties(ctx, subject, options),
  ]);
  const declared = snapshot.manifest?.features?.find((candidate) => candidate.id === feature);
  if (!declared) return { feature, entitled: false, known: false, purposes: [] };
  const purposes = declared.purposes.map((purpose) => evaluate(ctx, snapshot, parties, purpose));
  return {
    feature,
    entitled: purposes.every((decision) => decision.entitled),
    known: true,
    purposes,
  };
}
