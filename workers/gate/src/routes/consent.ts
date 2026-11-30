/**
 * The consent path (protocol §12): `GET` shows the consent page; `POST` takes the choice with
 * the recorded interaction, makes the consent record, its proof and its receipt, sets the cookie
 * and hands the record to the outbox.
 */
import {
  CONSENT_BUTTON_IDS,
  consentChoices,
  hashProof,
  newVisitorSubject,
  RETURN_PARAMETER,
  subjectKind,
  type ConsentRequest,
  type EventRecord,
  type StoredEvent,
} from "@consentedge/schema";
import * as v from "valibot";
import { buildProof, CaptureSchema, MAX_SUBMISSION_LENGTH } from "../consent/capture.ts";
import {
  consentInput,
  RecordError,
  sealConsent,
  type ConsentAct,
  type Recorder,
} from "../consent/record.ts";
import { json, readBody, redirect, refuse, withCookies } from "../http.ts";
import { enqueue } from "../outbox.ts";
import { consentPage } from "../pages/consent-page.ts";
import { noPolicyPage } from "../pages/policy-page.ts";
import { partyCookie, storePartyState, visitorCookie } from "../party.ts";
import type { Runtime } from "../runtime.ts";
import {
  fromThisSite,
  openSession,
  renderForSession,
  safeReturn,
  type Session,
} from "../session.ts";

const ids = v.pipe(v.array(v.string()), v.maxLength(256));

/** Valibot schema for the body the consent page posts. */
export const ConsentSubmissionSchema = v.strictObject({
  button: v.picklist(CONSENT_BUTTON_IDS),
  /** The boxes the party ticked. */
  selected: ids,
  return: v.exactOptional(v.string()),
  /** The policy version and the declarations the page showed. */
  version: v.number(),
  root: v.string(),
  offered: ids,
  capture: CaptureSchema,
});

/** A stored event without its ID: the form core's intake takes. */
export function withoutId(event: StoredEvent): EventRecord {
  const { id: _id, ...record } = event;
  return record as EventRecord;
}

/** The request that hands a consent record to core. */
export function consentRequest(act: ConsentAct): ConsentRequest {
  return { event: withoutId(act.event), proof: act.proof, receipt: act.receipt };
}

/** The `Set-Cookie` value that keeps a party's new state, and the state kept for later requests. */
export async function keepState(runtime: Runtime, act: ConsentAct): Promise<string> {
  if (subjectKind(act.state.subject) === "device") return visitorCookie(runtime, act.state);
  runtime.waitUntil(storePartyState(runtime, act.state));
  return partyCookie(runtime, act.state);
}

/** Who a session's record is for; a visitor without a cookie gets its ID now, and only now. */
export function recorderOf(session: Session): Recorder {
  const party = session.identity.party;
  if (!party) return { subject: newVisitorSubject() };
  return { subject: party.subject, actor: party.actor, authority: party.authority };
}

async function show(session: Session): Promise<Response> {
  const returnTo = safeReturn(
    session.url.searchParams.get(RETURN_PARAMETER),
    session.runtime.config.siteOrigin,
  );
  const cookies = session.identity.setCookies;
  if (!session.bundle) return withCookies(noPolicyPage(session), cookies);
  const rendered = renderForSession(session);
  if (!rendered) return withCookies(refuse("internal", "The policy cannot be rendered"), cookies);
  // Nothing is left to ask for: the signal refuses it, or the party cannot consent to it.
  if (session.decisions.offer.length === 0) return withCookies(redirect(returnTo, 302), cookies);
  return withCookies(
    consentPage(session, rendered.view, session.decisions.offer, returnTo),
    cookies,
  );
}

async function choose(session: Session): Promise<Response> {
  const { runtime, bundle, decisions } = session;
  if (!fromThisSite(session.request, runtime.config.siteOrigin)) {
    return refuse("forbidden", "A choice is made on the consent page of this site");
  }
  const text = await readBody(session.request, MAX_SUBMISSION_LENGTH);
  let body: unknown;
  try {
    body = JSON.parse(text ?? "");
  } catch {
    return refuse("invalid_request", "Expected a JSON body");
  }
  const parsed = v.safeParse(ConsentSubmissionSchema, body);
  if (!parsed.success) {
    return refuse("invalid_request", "The submission is malformed", {
      issues: parsed.issues.map((issue) => v.getDotPath(issue) ?? ""),
    });
  }
  const submission = parsed.output;
  const party = session.identity.party;
  if (party && (!party.mayConsent || party.state === null)) {
    return refuse("forbidden", "This party cannot consent here now");
  }
  // The choice is for what the page showed. If that is no longer what is in force, ask again.
  if (
    !bundle ||
    submission.version !== bundle.version.number ||
    submission.root !== bundle.version.root ||
    submission.offered.toSorted().join("\n") !== decisions.offer.join("\n") ||
    decisions.offer.length === 0
  ) {
    return refuse("conflict", "The policy in force is not the one the page showed");
  }
  if (submission.capture.button.id !== submission.button) {
    return refuse("invalid_request", "The recorded button is not the pressed one");
  }
  const built = buildProof(submission.capture, "consent_page");
  if (!built.ok) {
    return refuse("invalid_proof", "The recorded interaction does not verify", {
      failures: built.failures,
    });
  }
  const offered = bundle.declarations.filter((declaration) =>
    decisions.offer.includes(declaration.id),
  );
  let act: ConsentAct;
  try {
    act = await sealConsent(runtime, {
      bundle,
      record: consentInput(runtime, {
        bundle,
        decisions,
        recorder: recorderOf(session),
        offered: decisions.offer,
        granted: consentChoices(submission.button, offered, submission.selected),
        proof: await hashProof(built.proof),
      }),
      previous: party?.state ?? null,
      proof: built.proof,
    });
  } catch (error) {
    if (error instanceof RecordError) return refuse("forbidden", undefined, { code: error.code });
    throw error;
  }
  // The record goes to core after the response; the cookie holds the state from now on.
  runtime.waitUntil(enqueue(runtime.env, [{ kind: "consent", request: consentRequest(act) }]));
  const response = json({
    redirect: safeReturn(submission.return, runtime.config.siteOrigin),
    consent: act.event.id,
  });
  return withCookies(response, [...session.identity.setCookies, await keepState(runtime, act)]);
}

/** Answers the consent path. */
export async function consentRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    return show(await openSession(runtime, request));
  }
  if (request.method === "POST") return choose(await openSession(runtime, request));
  return refuse("invalid_request", "Expected GET or POST");
}
