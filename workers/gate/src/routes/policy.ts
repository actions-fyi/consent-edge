/**
 * The policy path (protocol §12): `GET` serves the approved policy as rendered for this party,
 * as a page or, for `Accept: text/markdown`, as Markdown. `POST` takes a withdrawal or an
 * erasure request and applies its effect on cookies and storage at once.
 */
import {
  deletionGuidance,
  entitledAnywhere,
  GATE_WELL_KNOWN,
  isDeclarationId,
  partyClearCookie,
  PRIVACY_MD_CONTENT_TYPE,
  visitorClearCookie,
  type ConsentState,
  type DeletionGuidance,
} from "@consentedge/schema";
import { makeErasureRequest, makeWithdrawal, RecordError } from "../consent/record.ts";
import { expireCookie, identityClearCookie, isGateCookie } from "../cookies.ts";
import { notRecorded, redirect, refuse, withCookies } from "../http.ts";
import { send } from "../outbox.ts";
import { noPolicyPage, policyPage } from "../pages/policy-page.ts";
import { expiryCookies } from "../response.ts";
import { partyCookie, storePartyState, visitorCookie } from "../party.ts";
import type { Runtime } from "../runtime.ts";
import { fromThisSite, openSession, renderForSession, type Session } from "../session.ts";

/** The query parameter that marks the page shown after an erasure request. */
const ERASED_PARAMETER = "erased";
/** The query parameter that names the declaration a withdrawal on this page was for. */
const WITHDRAWN_PARAMETER = "withdrawn";

/**
 * What is left for the user to do after the withdrawal or erasure request the page follows
 * (protocol §12, "Deletion guidance"). It is taken from the policy version in force alone and
 * names no party, so the page can show it to whoever asks.
 */
function guidanceOf(session: Session): DeletionGuidance[] {
  const declarations = session.bundle?.declarations ?? [];
  if (session.url.searchParams.has(ERASED_PARAMETER)) return deletionGuidance(declarations, "all");
  const withdrawn = session.url.searchParams.get(WITHDRAWN_PARAMETER);
  return withdrawn !== null && isDeclarationId(withdrawn)
    ? deletionGuidance(declarations, [withdrawn])
    : [];
}

function wantsMarkdown(request: Request): boolean {
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("text/markdown") && !accept.includes("text/html");
}

function show(session: Session): Response {
  const cookies = session.identity.setCookies;
  const erased = session.url.searchParams.has(ERASED_PARAMETER) ? session.texts.erased : undefined;
  if (!session.bundle) return withCookies(noPolicyPage(session, erased), cookies);
  const rendered = renderForSession(session);
  if (!rendered) return withCookies(refuse("internal", "The policy cannot be rendered"), cookies);
  if (wantsMarkdown(session.request)) {
    return withCookies(
      new Response(rendered.markdown, {
        headers: { "content-type": PRIVACY_MD_CONTENT_TYPE, "cache-control": "no-store" },
      }),
      cookies,
    );
  }
  return withCookies(policyPage(session, rendered.view, erased, guidanceOf(session)), cookies);
}

async function stateCookie(
  runtime: Runtime,
  state: ConsentState,
  device: boolean,
): Promise<string> {
  if (device) return visitorCookie(runtime, state);
  runtime.waitUntil(storePartyState(runtime, state));
  return partyCookie(runtime, state);
}

async function withdraw(session: Session, declaration: string): Promise<Response> {
  const { runtime, bundle, decisions } = session;
  const party = session.identity.party;
  const back = redirect(GATE_WELL_KNOWN.policy);
  if (!bundle || !party || party.state === null) return back;
  if (!party.mayConsent) return refuse("forbidden", "This party cannot withdraw here");
  // Only what stands can be withdrawn. Anything else changes nothing.
  if (party.state.grants[declaration]?.state !== "granted") return back;
  let made: Awaited<ReturnType<typeof makeWithdrawal>>;
  try {
    made = await makeWithdrawal(runtime, {
      bundle,
      decisions,
      recorder: { subject: party.subject, actor: party.actor, authority: party.authority },
      previous: party.state,
      declarations: [declaration],
    });
  } catch (error) {
    if (error instanceof RecordError) return refuse("forbidden", undefined, { code: error.code });
    throw error;
  }
  // No effect without a record on its way to core.
  if (!(await send(runtime.env, [{ kind: "events", events: [made.event] }]))) return notRecorded();
  // The withdrawal takes effect at once: what the party is entitled to is decided again with
  // the new state, so that the cookies of the withdrawn declaration and of every declaration
  // that depends on it are expired on this response. The page script removes the storage keys
  // on the next page.
  // Zones are left aside: what the party is entitled to anywhere on the site is not expired.
  const after = entitledAnywhere({
    ...decisions.context,
    party: { kind: party.kind, grants: made.state.grants, presented: made.state.presented },
  });
  // The page that follows says what is left for the user to do, if the policy says so.
  const guided = deletionGuidance(bundle.declarations, [declaration]).length > 0;
  const next = guided
    ? redirect(
        `${GATE_WELL_KNOWN.policy}?${WITHDRAWN_PARAMETER}=${encodeURIComponent(declaration)}`,
      )
    : back;
  return withCookies(next, [
    ...session.identity.setCookies,
    await stateCookie(runtime, made.state, party.kind === "device"),
    ...expiryCookies(session, after),
  ]);
}

async function erase(session: Session): Promise<Response> {
  const { runtime } = session;
  const party = session.identity.party;
  if (!party) return redirect(GATE_WELL_KNOWN.policy);
  let event: ReturnType<typeof makeErasureRequest>;
  try {
    event = makeErasureRequest(runtime, {
      decisions: session.decisions,
      recorder: { subject: party.subject, actor: party.actor, authority: party.authority },
      locale: session.bundle?.policy.locale ?? session.language,
    });
  } catch (error) {
    if (error instanceof RecordError) return refuse("forbidden", undefined, { code: error.code });
    throw error;
  }
  if (!(await send(runtime.env, [{ kind: "events", events: [event] }]))) return notRecorded();
  // An erasure request removes everything, the middleware's own cookies included.
  const secure = { secure: runtime.config.secure };
  const response = redirect(`${GATE_WELL_KNOWN.policy}?${ERASED_PARAMETER}=1`);
  response.headers.set("clear-site-data", '"cookies", "storage"');
  return withCookies(response, [
    visitorClearCookie(secure),
    partyClearCookie(secure),
    identityClearCookie(runtime.config.secure),
    ...session.cookies
      .filter((cookie) => cookie.name !== "" && !isGateCookie(cookie.name))
      .flatMap((cookie) => expireCookie(cookie.name, { host: session.url.hostname, path: "/" })),
  ]);
}

async function act(session: Session): Promise<Response> {
  if (!fromThisSite(session.request, session.runtime.config.siteOrigin)) {
    return refuse("forbidden", "Choices are changed on the policy page of this site");
  }
  let form: FormData;
  try {
    form = await session.request.formData();
  } catch {
    return refuse("invalid_request", "Expected form data");
  }
  const action = form.get("action");
  const declaration = form.get("declaration");
  if (action === "withdraw" && typeof declaration === "string") {
    return withdraw(session, declaration);
  }
  if (action === "erase") return erase(session);
  return refuse("invalid_request", "Unknown action");
}

/** Answers the policy path. */
export async function policyRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    // The policy page is about the site as a whole: zones limit nothing here.
    return show(await openSession(runtime, request, { path: undefined }));
  }
  if (request.method === "POST") {
    return act(await openSession(runtime, request, { path: undefined }));
  }
  return refuse("invalid_request", "Expected GET or POST");
}
