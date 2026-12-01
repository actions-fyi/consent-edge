/**
 * The records the middleware makes (protocol §7): a consent record with its receipt, a
 * withdrawal, an erasure request, and the party's consent state after each.
 */
import {
  computeConsentState,
  hashProof,
  hasRequiredAuthority,
  jurisdictionCode,
  parseEvent,
  PROTOCOL_VERSION,
  recordRefusal,
  signConsentReceipt,
  toTimestamp,
  withEventId,
  type ConsentGrant,
  type ConsentProof,
  type ConsentState,
  type DeclarationId,
  type EventInput,
  type EventRecord,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import type { Decisions } from "../decide.ts";
import type { Party } from "../party.ts";
import type { Runtime } from "../runtime.ts";
import { expiryOf } from "../site.ts";
import type { PolicyBundle } from "../sources.ts";

/** Who a record is made for: a party, or a visitor who gets an ID with this record. */
export interface Recorder {
  subject: SubjectId;
  actor?: SubjectId | undefined;
  authority?: Party["authority"];
}

/** Thrown when a record must not be made. `code` says why and is safe to show. */
export class RecordError extends Error {
  override readonly name = "RecordError";
  readonly code: string;
  constructor(code: string) {
    super(`The record cannot be made: ${code}`);
    this.code = code;
  }
}

function common(runtime: Runtime, recorder: Recorder, decisions: Decisions, locale: string) {
  return {
    v: PROTOCOL_VERSION as typeof PROTOCOL_VERSION,
    app: runtime.config.app,
    subject: recorder.subject,
    ...(recorder.actor === undefined
      ? {}
      : { actor: recorder.actor, authority: recorder.authority ?? [] }),
    occurredAt: toTimestamp(runtime.now),
    origin: "gate" as const,
    context: recordContext(decisions, locale),
  };
}

function checked(input: EventInput, bundle: PolicyBundle | null): EventRecord {
  const parsed = parseEvent(input);
  if (!parsed.ok) throw new RecordError("invalid_event");
  const refusal = recordRefusal(parsed.event, bundle?.declarations);
  if (refusal) throw new RecordError(refusal);
  if (!hasRequiredAuthority(parsed.event)) throw new RecordError("missing_authority");
  return parsed.event;
}

/** A consent record, ready for core, and the party's state with it. */
export interface ConsentAct {
  event: StoredEvent;
  proof: ConsentProof;
  receipt: string;
  state: ConsentState;
}

/**
 * The party's state after a record the middleware made itself. The grants of the declarations
 * the record decides are computed from it as core will compute them; the others stay. The
 * digest is left out: the middleware holds a record core has not confirmed.
 */
async function stateAfter(
  runtime: Runtime,
  bundle: PolicyBundle,
  previous: ConsentState | null,
  event: StoredEvent,
  decided: readonly DeclarationId[],
): Promise<ConsentState> {
  const fresh = await computeConsentState({
    subject: event.subject,
    events: [event],
    version: bundle.version,
    expiry: expiryOf(runtime.site, runtime.now),
  });
  const grants: Record<DeclarationId, ConsentGrant> = {};
  for (const declaration of bundle.declarations) {
    if (!declaration.optional) continue;
    const grant = decided.includes(declaration.id)
      ? fresh.grants[declaration.id]
      : previous?.grants[declaration.id];
    if (grant && grant.state !== "none") grants[declaration.id] = grant;
  }
  // What was presented before counts on, if it was presented for this version: a declaration
  // presented once for a version is not presented again.
  const before = previous?.policyVersion === bundle.version.number ? previous.presented : [];
  return {
    subject: event.subject,
    policyVersion: bundle.version.number,
    consentVersion: (previous?.consentVersion ?? 0) + 1,
    answered: event.type === "consent" ? fresh.answered : (previous?.answered ?? null),
    presented: [...new Set([...before, ...fresh.presented])].toSorted(),
    grants,
  };
}

/**
 * The context every record of a request carries (protocol §7): the locale served, the place
 * resolved, and whether the request carried the Global Privacy Control signal.
 */
export function recordContext(
  decisions: Decisions,
  locale: string,
): { locale: string; region?: string; gpc: boolean } {
  const region = jurisdictionCode(decisions.jurisdiction);
  return { locale, ...(region === undefined ? {} : { region }), gpc: decisions.gpc };
}

/** The consent record of one act on the consent page, before it is checked and signed. */
export function consentInput(
  runtime: Runtime,
  input: {
    bundle: PolicyBundle;
    decisions: Decisions;
    recorder: Recorder;
    /** The declarations the page offered, each with a box. */
    offered: readonly DeclarationId[];
    /**
     * Every declaration the page presented: the offered ones, and the required declarations of
     * a zone it showed without a box (protocol §7).
     */
    presented: readonly DeclarationId[];
    /** The offered declarations the party allowed. */
    granted: readonly DeclarationId[];
    /** The hash of the proof of consent. */
    proof: string;
  },
): Extract<EventInput, { type: "consent" }> {
  const { bundle } = input;
  const offered: Record<DeclarationId, { revision: number; block: string }> = {};
  for (const id of input.offered) {
    const declaration = bundle.declarations.find((entry) => entry.id === id);
    if (!declaration) throw new RecordError("unknown_declaration");
    offered[id] = { revision: declaration.revision, block: declaration.block };
  }
  return {
    ...common(runtime, input.recorder, input.decisions, bundle.policy.locale),
    type: "consent",
    version: bundle.version.number,
    policy: bundle.version.root,
    offered,
    granted: [...input.granted].toSorted(),
    presented: [...new Set(input.presented)].toSorted(),
    proof: input.proof,
  };
}

/**
 * Checks and signs a consent record: the event with its ID, the middleware's receipt over it,
 * and the party's new state. `carried` names grants the record does not hold but core adds with
 * it: those an identity merge carries.
 */
export async function sealConsent(
  runtime: Runtime,
  input: {
    bundle: PolicyBundle;
    record: Extract<EventInput, { type: "consent" }>;
    previous: ConsentState | null;
    proof: ConsentProof;
    carried?: readonly DeclarationId[];
  },
): Promise<ConsentAct> {
  const { bundle } = input;
  if (input.record.proof !== (await hashProof(input.proof))) throw new RecordError("invalid_proof");
  const event = await withEventId(checked(input.record, bundle));
  const receipt = await signConsentReceipt(event, {
    ...runtime.keys.signer,
    issuer: runtime.config.siteOrigin,
    now: runtime.now,
  });
  const offered = Object.keys(input.record.offered);
  const state = await stateAfter(runtime, bundle, input.previous, event, offered);
  for (const id of input.carried ?? []) {
    const declaration = bundle.declarations.find((entry) => entry.id === id);
    if (!declaration || state.grants[id]?.state === "granted") continue;
    // Core counts the validity of a carried grant from the visitor's consent. The middleware
    // does not hold that record; core's state replaces this one within minutes.
    state.grants[id] = {
      state: "granted",
      revision: declaration.revision,
      since: event.occurredAt,
    };
  }
  return { event, proof: input.proof, receipt, state };
}

/** A withdrawal: its own record, and the state after it (protocol §7). */
export async function makeWithdrawal(
  runtime: Runtime,
  input: {
    bundle: PolicyBundle;
    decisions: Decisions;
    recorder: Recorder;
    previous: ConsentState;
    declarations: readonly DeclarationId[];
  },
): Promise<{ event: EventRecord; state: ConsentState }> {
  const { bundle, recorder } = input;
  const event = checked(
    {
      ...common(runtime, recorder, input.decisions, bundle.policy.locale),
      type: "withdrawn",
      declarations: [...input.declarations].toSorted(),
    },
    bundle,
  );
  const stored = await withEventId(event);
  const state = await stateAfter(runtime, bundle, input.previous, stored, input.declarations);
  return { event, state };
}

/** How long core and the app have to complete an erasure request the middleware records. */
export const ERASURE_DEADLINE_DAYS = 30;

/** An erasure request for the party (protocol §7): everything is removed. */
export function makeErasureRequest(
  runtime: Runtime,
  input: { decisions: Decisions; recorder: Recorder; locale: string },
): EventRecord {
  const random = crypto.getRandomValues(new Uint8Array(12));
  const id = [...random].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return checked(
    {
      ...common(runtime, input.recorder, input.decisions, input.locale),
      type: "request_erasure",
      request: `req_${id}`,
      deadline: toTimestamp(runtime.now + ERASURE_DEADLINE_DAYS * 24 * 60 * 60 * 1000),
    },
    null,
  );
}
