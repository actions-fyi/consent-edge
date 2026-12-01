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
  decisionPath,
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
  /** The declarations the page offered with a box. */
  offered: ids,
  /** Everything the page presented: the offer, and the required declarations of a zone. */
  presented: ids,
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

/** What a consent page shows: the boxes, and everything it presents. */
interface Shown {
  /** The optional declarations with a box, sorted. */
  offer: DeclarationId[];
  /** `offer` and the required declarations of a zone the page shows without a box, sorted. */
  present: DeclarationId[];
}

/**
 * What the consent page shows. Normally what `promptDecision` says for the path the party came
 * from: the unanswered optional declarations that are active there, and the required
 * declarations of a zone that were not presented yet (protocol §12, "The consent page"). With
 * `switch=<declaration>`, for a declaration the party can switch on itself: exactly that
 * declaration (protocol §8).
 */
function shownOf(session: Session, wanted: string | null): Shown {
  const { offer, present, switchable } = session.decisions;
  if (wanted !== null && switchable.includes(wanted)) return { offer: [wanted], present: [wanted] };
  return { offer, present };
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.toSorted().join("\n") === b.toSorted().join("\n");

/** True when what a submission says the page showed is what a page can have shown this party. */
function isShown(session: Session, offered: readonly string[], presented: readonly string[]) {
  const { offer, present, switchable } = session.decisions;
  if (presented.length === 0) return false;
  if (same(offered, offer) && same(presented, present)) return true;
  return offered.length === 1 && same(presented, offered) && switchable.includes(offered[0] ?? "");
}

async function show(session: Session, returnTo: string): Promise<Response> {
  const cookies = session.identity.setCookies;
  if (!session.bundle) return withCookies(noPolicyPage(session), cookies);
  const shown = shownOf(session, session.url.searchParams.get(SWITCH_PARAMETER));
  // Nothing is left to present: the party has answered, the signal refuses it, or the party
  // cannot consent to it.
  if (shown.present.length === 0) return withCookies(redirect(returnTo, 302), cookies);
  // A party that has answered this policy version is shown what the page presents, and no more:
  // the declarations of the zone it enters, or the ones that are due again. A party that has
  // not is shown the whole policy.
  const rendered = renderForSession(
    session,
    session.decisions.answeredVersion ? shown.present : undefined,
  );
  if (!rendered) return withCookies(refuse("internal", "The policy cannot be rendered"), cookies);
  const token = await issuePageToken(session, {
    surface: "consent_page",
    version: session.bundle.version.number,
    root: session.bundle.version.root,
    offered: shown.offer,
    presented: shown.present,
  });
  return withCookies(consentPage(session, rendered.view, shown, returnTo, token), cookies);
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

async function choose(runtime: Runtime, request: Request): Promise<Response> {
  if (!fromThisSite(request, runtime.config.siteOrigin)) {
    return refuse("forbidden", "A choice is made on the consent page of this site");
  }
  const text = await readBody(request, MAX_SUBMISSION_LENGTH);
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
  const returnTo = safeReturn(submission.return, runtime.config.siteOrigin);
  // The choice is decided for the path the page was shown for: the one the party came from.
  const session = await openSession(runtime, request, { path: decisionPath(returnTo) });
  const { bundle, decisions } = session;
  const party = session.identity.party;
  if (party && (!party.mayConsent || party.state === null)) {
    return refuse("forbidden", "This party cannot consent here now");
  }
  // The choice is for what the page showed. If that is no longer what is in force, ask again.
  if (
    !bundle ||
    submission.version !== bundle.version.number ||
    submission.root !== bundle.version.root ||
    !isShown(session, submission.offered, submission.presented)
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
    presented: submission.presented,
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
        presented: submission.presented,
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
  const response = json({ redirect: returnTo, consent: act.event.id });
  return withCookies(response, [...session.identity.setCookies, await keepState(runtime, act)]);
}

/** Answers the consent path. */
export async function consentRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    const returnTo = safeReturn(
      new URL(request.url).searchParams.get(RETURN_PARAMETER),
      runtime.config.siteOrigin,
    );
    // The page presents what is to ask on the path the party came from (protocol §12).
    const session = await openSession(runtime, request, { path: decisionPath(returnTo) });
    return show(session, returnTo);
  }
  if (request.method === "POST") return choose(runtime, request);
  return refuse("invalid_request", "Expected GET or POST");
}
