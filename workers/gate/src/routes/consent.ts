/**
 * The consent path (protocol §12): `GET` shows the consent page; `POST` takes the choice with
 * the recorded interaction, makes the consent record, its proof and its receipt, hands the record
 * to the outbox and then sets the cookie.
 */
import {
  CONSENT_BUTTON_IDS,
  consentChoices,
  hashProof,
  newVisitorSubject,
  RETURN_PARAMETER,
  subjectKind,
  SWITCH_PARAMETER,
  type DeclarationId,
  type ConsentRequest,
  type EventRecord,
  type StoredEvent,
} from "@consentedge/schema";
import * as v from "valibot";
import {
  buildProof,
  CaptureSchema,
  MAX_SUBMISSION_LENGTH,
  type Capture,
} from "../consent/capture.ts";
import { issuePageToken, takePageToken, type PageShown } from "../consent/page-token.ts";
import {
  consentInput,
  RecordError,
  sealConsent,
  type ConsentAct,
  type Recorder,
} from "../consent/record.ts";
import { json, notRecorded, readBody, redirect, refuse, withCookies } from "../http.ts";
import { send } from "../outbox.ts";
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
  /** The page token the page was served with. */
  token: v.pipe(v.string(), v.maxLength(4096)),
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

/**
 * What the consent page offers. Normally what remains to ask for. With `switch=<declaration>`,
 * for a declaration Global Privacy Control refuses and the party could consent to: exactly that
 * declaration, so that the party can switch it on itself (protocol §8).
 */
function offerOf(session: Session, wanted: string | null): DeclarationId[] {
  const { offer, overridable } = session.decisions;
  return wanted !== null && overridable.includes(wanted) ? [wanted] : offer;
}

/** True when a posted offer is one the page can have shown to this party. */
function isOffer(session: Session, offered: readonly string[]): boolean {
  const { offer, overridable } = session.decisions;
  if (offered.length === 0) return false;
  if (offered.toSorted().join("\n") === offer.join("\n")) return true;
  return offered.length === 1 && overridable.includes(offered[0] as string);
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
  const offer = offerOf(session, session.url.searchParams.get(SWITCH_PARAMETER));
  // Nothing is left to ask for: the signal refuses it, or the party cannot consent to it.
  if (offer.length === 0) return withCookies(redirect(returnTo, 302), cookies);
  const token = await issuePageToken(session, {
    surface: "consent_page",
    version: session.bundle.version.number,
    root: session.bundle.version.root,
    offered: offer,
  });
  return withCookies(consentPage(session, rendered.view, offer, returnTo, token), cookies);
}

/**
 * Takes the page token of a submission (see page-token.ts). Returns the token's ID, or the
 * answer that refuses the submission: `conflict` for a token that is stale or used, so that the
 * page is shown again, and `invalid_proof` for a press dated before the page was served.
 */
export async function takeToken(
  session: Session,
  token: string,
  capture: Capture,
  shown: PageShown,
): Promise<string | Response> {
  const pressedAt = capture.samples.at(-1)?.[1] ?? 0;
  const taken = await takePageToken(session, token, shown, pressedAt);
  if (taken.ok) return taken.id;
  if (taken.reason === "too_early") {
    return refuse("invalid_proof", "The button was pressed before the page was served", {
      failures: ["too_early"],
    });
  }
  return refuse("conflict", "The page is no longer the one the middleware served", {
    code: `page_${taken.reason}`,
  });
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
    !isOffer(session, submission.offered)
  ) {
    return refuse("conflict", "The policy in force is not the one the page showed");
  }
  if (submission.capture.button.id !== submission.button) {
    return refuse("invalid_request", "The recorded button is not the pressed one");
  }
  const offer = submission.offered.toSorted();
  // The choice comes from a page this middleware served: its token is taken, once.
  const taken = await takeToken(session, submission.token, submission.capture, {
    surface: "consent_page",
    version: bundle.version.number,
    root: bundle.version.root,
    offered: offer,
  });
  if (taken instanceof Response) return taken;
  const built = buildProof(submission.capture, "consent_page", taken);
  if (!built.ok) {
    return refuse("invalid_proof", "The recorded interaction does not verify", {
      failures: built.failures,
    });
  }
  const offered = bundle.declarations.filter((declaration) => offer.includes(declaration.id));
  let act: ConsentAct;
  try {
    act = await sealConsent(runtime, {
      bundle,
      record: consentInput(runtime, {
        bundle,
        decisions,
        recorder: recorderOf(session),
        offered: offer,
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
  // The record is handed to the outbox first. Only then does the cookie hold the new state: a
  // choice whose record is not on its way to core has no effect.
  if (!(await send(runtime.env, [{ kind: "consent", request: consentRequest(act) }]))) {
    return withCookies(notRecorded(), session.identity.setCookies);
  }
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
