/**
 * Recording a consent (protocol §7, §11): one `consent` record with the proof of consent it
 * names and a receipt over the record. Core verifies all three before it stores them, and keeps
 * the proof beside the event.
 */
import {
  AuthError,
  eventId,
  hasRequiredAuthority,
  recordRefusal,
  timestampMs,
  toTimestamp,
  verifyConsentProof,
  verifyConsentReceipt,
} from "@consentedge/schema";
import type {
  ConsentEvent,
  ConsentProof,
  ConsentResponse,
  Jwks,
  StoredEvent,
} from "@consentedge/schema";
import { HttpProblem } from "../http/problem.ts";
import type { AppRecord, PolicyRow, Store } from "../store/index.ts";
import { enqueueGatePoke, enqueueWebhook, type WebhookQueue } from "../webhooks/messages.ts";
import { partyState } from "./state.ts";

/** What recording a consent needs from its surroundings. */
export interface ConsentContext {
  store: Store;
  queue: WebhookQueue;
  /** Now, in milliseconds since the epoch. */
  now: number;
  /** How far ahead of now a record may be dated, in milliseconds. */
  skewWindowMs: number;
  /** Core's origin, when a request is at hand. */
  origin?: string | undefined;
}

/** Who signed the receipt, and how core checks it. */
export interface ReceiptCheck {
  /** Runs a verification against the signer's key set. */
  withKeys: <T>(run: (keys: Jwks) => Promise<T>) => Promise<T>;
  /** The `iss` the receipt must carry: the site's origin, or core's for the privacy portal. */
  issuer: string;
  /** The `origin` the record must have: `gate` for the middleware, `core` for the portal. */
  origin: "gate" | "core";
}

/** A consent with its proof and receipt, as `POST /v1/apps/{app}/consents` takes it. */
export interface ConsentSubmission {
  event: ConsentEvent;
  proof: ConsentProof;
  receipt: string;
}

function refused(code: string, detail: string): HttpProblem {
  return new HttpProblem("invalid_event", { detail, extensions: { code } });
}

/**
 * Checks a consent record against what may be recorded (protocol §7, "Who may record what") and
 * against the policy version it names. Throws `invalid_event` with a `code`:
 *
 * - `foreign_app`, `origin_not_allowed`, `missing_authority`, `in_the_future`;
 * - `unknown_declaration`: the app has no such version, the version was never in force, or its
 *   root is not the record's `policy`;
 * - `offer_mismatch`: an offered declaration's revision or block hash is not the version's;
 * - the refusals of `recordRefusal`.
 */
export async function checkConsentRecord(
  context: Pick<ConsentContext, "store" | "now" | "skewWindowMs">,
  app: AppRecord,
  event: ConsentEvent,
  origin: ReceiptCheck["origin"],
): Promise<PolicyRow> {
  if (event.app !== app.id) throw refused("foreign_app", "The record is for another app.");
  if (event.origin !== origin) {
    throw refused("origin_not_allowed", `The record's origin must be ${origin}.`);
  }
  if (!hasRequiredAuthority(event)) {
    throw refused("missing_authority", "The actor's authority does not cover a consent.");
  }
  if (timestampMs(event.occurredAt) > context.now + context.skewWindowMs) {
    throw refused("in_the_future", "The record is dated in the future.");
  }
  const version = await context.store.getPolicy(app.id, event.version);
  if (!version || version.inForceAt === null || version.version.root !== event.policy) {
    throw refused(
      "unknown_declaration",
      "The record names a policy version that was never in force for the app.",
    );
  }
  const { declarations } = version.version;
  const refusal = recordRefusal(event, declarations);
  if (refusal !== null) throw refused(refusal, "The record must not be recorded.");
  for (const [id, offered] of Object.entries(event.offered)) {
    const declaration = declarations.find((entry) => entry.id === id);
    if (declaration?.revision !== offered.revision || declaration.block !== offered.block) {
      throw refused(
        "offer_mismatch",
        "An offered declaration does not have the revision and text of the policy version.",
      );
    }
  }
  return version;
}

/**
 * Verifies the receipt and the proof of a consent record (protocol §7). Throws `invalid_proof`
 * with a `code` (`receipt` or `proof`) and the reasons; never with a received value.
 */
export async function verifyEvidence(
  submission: ConsentSubmission,
  check: ReceiptCheck,
): Promise<void> {
  try {
    await check.withKeys((keys) =>
      verifyConsentReceipt(submission.receipt, submission.event, keys, { issuer: check.issuer }),
    );
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    throw new HttpProblem("invalid_proof", {
      detail: "The receipt does not verify.",
      extensions: { code: "receipt", reason: error.code },
    });
  }
  const verified = await verifyConsentProof(submission.event, submission.proof);
  if (!verified.ok) {
    throw new HttpProblem("invalid_proof", {
      detail: "The proof of consent does not verify.",
      extensions: { code: "proof", failures: verified.failures },
    });
  }
}

/**
 * Stores a verified consent: the proof beside the event, then the event. The proof is written
 * first, so that an event in the log always has its proof. Returns the stored event and whether
 * it was new.
 */
export async function storeConsent(
  context: Pick<ConsentContext, "store" | "now">,
  app: AppRecord,
  submission: ConsentSubmission,
): Promise<{ event: StoredEvent; status: "stored" | "duplicate" }> {
  const id = await eventId(submission.event);
  const stored = { ...submission.event, id } as StoredEvent;
  // A record core already has is not stored again, and neither is its proof: a proof that an
  // erasure removed does not come back because the same consent is sent once more.
  const known = await context.store.subjectEvents(app.id, stored.subject);
  if (known.some((event) => event.id === id)) return { event: stored, status: "duplicate" };
  const receivedAt = toTimestamp(context.now);
  await context.store.putProof({
    app: app.id,
    event: id,
    subject: stored.subject,
    proof: submission.proof,
    receipt: submission.receipt,
    createdAt: receivedAt,
  });
  const result = await context.store.appendEvents(app.id, [stored], { receivedAt });
  return { event: stored, status: result.outcomes[0] ?? "duplicate" };
}

/** Tells the app that a subject's records changed. A poke that cannot be enqueued is dropped. */
export async function pokeApp(
  context: Pick<ConsentContext, "queue" | "origin">,
  app: string,
  subjects: string[],
): Promise<void> {
  try {
    await enqueueWebhook(context.queue, app, { type: "sync.poke", subjects }, context.origin);
  } catch {
    // The app finds the records at its next sync.
  }
}

/**
 * Tells the middleware of the app's site that a subject's records changed without it. A poke
 * that cannot be enqueued is dropped: the middleware finds the records at its next renewal.
 */
export async function pokeGate(
  context: Pick<ConsentContext, "queue" | "origin">,
  app: string,
  subjects: string[],
): Promise<void> {
  try {
    await enqueueGatePoke(context.queue, app, subjects, context.origin);
  } catch {
    // See above.
  }
}

/**
 * Records a consent: checks the record, verifies receipt and proof, stores both and answers the
 * party's consent state with it (protocol §11, `POST /v1/apps/{app}/consents`). Idempotent by
 * the record's ID.
 */
export async function recordConsent(
  context: ConsentContext,
  app: AppRecord,
  submission: ConsentSubmission,
  check: ReceiptCheck,
): Promise<ConsentResponse> {
  await checkConsentRecord(context, app, submission.event, check.origin);
  await verifyEvidence(submission, check);
  const { event, status } = await storeConsent(context, app, submission);
  if (status === "stored") {
    await pokeApp(context, app.id, [event.subject]);
    // A consent given in the portal: the middleware did not record it and is told as well.
    if (check.origin === "core") await pokeGate(context, app.id, [event.subject]);
  }
  const { state } = await partyState(context.store, app, event.subject, context.now);
  return { id: event.id, status, state };
}
