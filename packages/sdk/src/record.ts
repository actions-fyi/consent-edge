/**
 * Recording events in the app (protocol §6; architecture, "Consent in an integrated app"): the
 * event goes to the local table and the outbox in one batch and is effective at once. Core
 * receives it later. Nothing here calls core.
 */
import {
  NOTICE_DOCUMENT,
  parseEvent,
  PROTOCOL_VERSION,
  recordRefusal,
  REQUIRED_AUTHORITY,
  subjectApp,
  subjectKind,
  toTimestamp,
  withEventId,
  type AuthorityScope,
  type EventInput,
  type EventType,
  type Hash,
  type Instrument,
  type PurposeId,
  type RecordRefusal,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import type { ActorInput } from "./config.ts";
import type { Context } from "./context.ts";
import { processDeletions } from "./deletions.ts";
import { InvalidEventError, RecordRefusedError, UnknownDeclarationError } from "./errors.ts";
import { applyEvents } from "./state/events.ts";
import { documentVersion, loadSnapshot, purposeEnabled } from "./state/snapshot.ts";

/** What every recording call takes. */
export interface RecordInput extends ActorInput {
  /** The person or organisation the record is about. */
  subject: SubjectId;
  /** When it happened. Defaults to now. */
  occurredAt?: Date | number;
  /** Locale and region the subject saw. Nothing else about the client is ever recorded. */
  context?: { locale?: string; region?: string };
}

/** Input of `grant`, `withdraw` and `object`. */
export interface PurposeRecordInput extends RecordInput {
  purpose: PurposeId;
  /** The policy version the subject saw, if the app knows it. */
  policy?: Hash;
}

/** Input of `withdraw` and `object`. */
export interface EndPurposeInput extends PurposeRecordInput {
  /**
   * Leave the deletion callback to the next scheduled run instead of running it before the call
   * returns. Defaults to `false`.
   */
  deferDeletion?: boolean;
}

/** Input of `accept` and `noticeShown`. */
export interface DocumentRecordInput extends RecordInput {
  /** The document, e.g. `terms`, `privacy_notice`. */
  document: string;
  /** The policy version. Defaults to the published one for the context's locale and region. */
  policy?: Hash;
}

/** Input of `accept`. */
export interface AcceptInput extends DocumentRecordInput {
  /** The document revision accepted. Defaults to the published one. */
  revision?: number;
}

function common(ctx: Context, type: EventType, input: RecordInput): Record<string, unknown> {
  const kind = subjectKind(input.subject);
  if (kind !== "person" && kind !== "organisation") {
    throw new InvalidEventError("The app records events for persons and organisations only");
  }
  if (subjectApp(input.subject) !== ctx.app) {
    throw new InvalidEventError("The subject belongs to another app");
  }
  const required = REQUIRED_AUTHORITY[type];
  // A person manages their own consent; for an organisation somebody has to have acted.
  const actor = input.actor ?? (kind === "person" && required !== null ? input.subject : undefined);
  if (actor === undefined && kind === "organisation" && required !== null) {
    throw new InvalidEventError("An organisation's event needs the actor who performed it");
  }
  const authority: readonly AuthorityScope[] | undefined =
    input.authority ?? (actor !== undefined && required !== null ? [required] : undefined);
  if (actor !== undefined) {
    if (authority === undefined) {
      throw new InvalidEventError("An actor needs the authority the app asserts for it");
    }
    if (required !== null && !authority.includes(required)) {
      throw new InvalidEventError(`Recording ${type} needs the authority ${required}`);
    }
  }
  return {
    v: PROTOCOL_VERSION,
    type,
    subject: input.subject,
    ...(actor === undefined ? {} : { actor, authority: [...(authority ?? [])] }),
    occurredAt: toTimestamp(input.occurredAt ?? ctx.now()),
    origin: "app",
    ...(input.context === undefined ? {} : { context: input.context }),
  };
}

const REFUSALS: Readonly<Record<RecordRefusal, string>> = {
  not_the_data_subject:
    "Consent is the person's own: the actor of a consent for a person must be that person",
  wrong_instrument: "This kind of record does not fit the purpose's instrument",
  not_acceptable: "A notice is shown, not accepted",
};

/**
 * Validates and stores an event. `instrument` is the instrument of the purpose the event names,
 * for the rules about who may record what (legal rules C9, N2).
 */
async function store(
  ctx: Context,
  candidate: Record<string, unknown>,
  instrument?: Instrument,
): Promise<StoredEvent> {
  const parsed = parseEvent(candidate as EventInput);
  if (!parsed.ok) {
    const where = parsed.issues.map((issue) => issue.path || "event").join(", ");
    throw new InvalidEventError(`Not a valid event: ${where}`);
  }
  const refusal = recordRefusal(parsed.event, instrument);
  if (refusal !== null) throw new RecordRefusedError(refusal, REFUSALS[refusal]);
  const event = await withEventId(parsed.event);
  await applyEvents(ctx, [event], { outbox: true });
  return event;
}

/**
 * Records that the subject consented to a purpose, at the revision and with the section of the
 * published manifest. The purpose is entitled from now on, if nothing else stands against it.
 * The event names the policy version of the privacy notice in force for the context's locale and
 * region, unless the app names another: the text the consent was given against.
 *
 * Throws {@link UnknownDeclarationError} for a purpose that is not published: it cannot be
 * granted yet. Throws {@link RecordRefusedError} when the consent would not count or must not be
 * recorded: the purpose does not run on consent (`wrong_instrument`), the actor is not the person
 * the consent is for (`not_the_data_subject`), the deployment has the purpose switched off
 * (`purpose_disabled`), or the subject withdrew within the skew window before
 * (`withdrawn_recently`, with `retryAt`: the withdrawal wins, protocol §6).
 */
export async function recordGrant(ctx: Context, input: PurposeRecordInput): Promise<StoredEvent> {
  const snapshot = await loadSnapshot(ctx);
  const purpose = snapshot.purposes.get(input.purpose);
  if (!purpose) {
    throw new UnknownDeclarationError(`${input.purpose} is not in the published manifest`);
  }
  const base = common(ctx, "granted", input);
  const candidate = {
    ...base,
    purpose: purpose.id,
    revision: purpose.revision,
    ...(purpose.section ? { section: purpose.section.hash } : {}),
  };
  if (purpose.instrument !== "consent") {
    throw new RecordRefusedError("wrong_instrument", REFUSALS.wrong_instrument);
  }
  if (!purposeEnabled(ctx, snapshot, purpose)) {
    throw new RecordRefusedError(
      "purpose_disabled",
      `The deployment has ${purpose.id} switched off`,
    );
  }
  const occurredAt = Date.parse(base["occurredAt"] as string);
  const last = await ctx.db
    .prepare(
      `SELECT state, occurred_at AS occurredAt FROM ${ctx.t.grants}
       WHERE subject = ? AND purpose = ?`,
    )
    .bind(input.subject, purpose.id)
    .first<{ state: string; occurredAt: string }>();
  if (last && last.state !== "granted") {
    const until = Date.parse(last.occurredAt) + snapshot.skewWindowMs;
    if (occurredAt >= Date.parse(last.occurredAt) && occurredAt <= until) {
      throw new RecordRefusedError(
        "withdrawn_recently",
        "Consent was withdrawn a moment ago; it can be given again shortly",
        toTimestamp(until + 1),
      );
    }
  }
  const policy =
    input.policy ?? documentVersion(snapshot, NOTICE_DOCUMENT, input.context ?? {})?.policy;
  return store(
    ctx,
    { ...candidate, ...(policy === undefined ? {} : { policy }) },
    purpose.instrument,
  );
}

async function endPurpose(
  ctx: Context,
  type: "withdrawn" | "objected",
  input: EndPurposeInput,
): Promise<StoredEvent> {
  const snapshot = await loadSnapshot(ctx);
  const purpose =
    snapshot.purposes.get(input.purpose) ??
    ctx.generated.manifest.purposes.find((candidate) => candidate.id === input.purpose);
  if (!purpose) throw new UnknownDeclarationError(`${input.purpose} is not a declared purpose`);
  const event = await store(
    ctx,
    {
      ...common(ctx, type, input),
      purpose: purpose.id,
      revision: purpose.revision,
      ...(input.policy === undefined ? {} : { policy: input.policy }),
    },
    purpose.instrument,
  );
  if (!input.deferDeletion) await processDeletions(ctx, { subject: input.subject });
  return event;
}

/**
 * Records a withdrawal of consent (for `consent` purposes; anything else is refused with
 * {@link RecordRefusedError} `wrong_instrument`). The purpose is off at once, and the purpose's deletion
 * callback runs before the call returns (unless deferred). If the callback fails, the withdrawal
 * still stands and the deletion is tried again by the scheduled run.
 */
export function recordWithdrawal(ctx: Context, input: EndPurposeInput): Promise<StoredEvent> {
  return endPurpose(ctx, "withdrawn", input);
}

/**
 * Records an objection (for `legitimate_interest` and `source_terms` purposes; anything else is
 * refused with {@link RecordRefusedError} `wrong_instrument`). See `recordWithdrawal`.
 */
export function recordObjection(ctx: Context, input: EndPurposeInput): Promise<StoredEvent> {
  return endPurpose(ctx, "objected", input);
}

async function documentMembers(
  ctx: Context,
  input: AcceptInput,
): Promise<{ policy: Hash | undefined; revision: number | undefined }> {
  const snapshot = await loadSnapshot(ctx);
  const version = documentVersion(snapshot, input.document, input.context);
  return {
    policy: input.policy ?? version?.policy,
    revision: input.revision ?? version?.revision,
  };
}

/**
 * Records that the subject accepted a document (terms, processing agreement, confidentiality
 * terms) at its published revision. The privacy notice cannot be accepted (legal rule N2):
 * {@link RecordRefusedError} `not_acceptable`.
 */
export async function recordAcceptance(ctx: Context, input: AcceptInput): Promise<StoredEvent> {
  if (input.document === NOTICE_DOCUMENT || ctx.noticeDocuments.includes(input.document)) {
    throw new RecordRefusedError("not_acceptable", REFUSALS.not_acceptable);
  }
  const { policy, revision } = await documentMembers(ctx, input);
  if (policy === undefined || revision === undefined) {
    throw new UnknownDeclarationError(
      `No single published version of ${input.document} is known for this locale and region`,
    );
  }
  return store(ctx, {
    ...common(ctx, "accepted", input),
    document: input.document,
    policy,
    revision,
  });
}

/** Records that a notice was shown to a person or organisation. */
export async function recordNoticeShown(
  ctx: Context,
  input: DocumentRecordInput,
): Promise<StoredEvent> {
  const { policy } = await documentMembers(ctx, input);
  if (policy === undefined) {
    throw new UnknownDeclarationError(
      `No single published version of ${input.document} is known for this locale and region`,
    );
  }
  return store(ctx, { ...common(ctx, "notice_shown", input), document: input.document, policy });
}
