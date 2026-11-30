/**
 * Everything the middleware knows about one request before it acts: the policy in force, the
 * party, and the decisions (protocol §12). Shared by the request path and the middleware's own
 * pages.
 */
import {
  GATE_WELL_KNOWN,
  refreshConsentState,
  renderPolicy,
  renderVariables,
  rightsSectionOf,
  RETURN_PARAMETER,
  visitorClearCookie,
  type ConsentedgeSectionLanguage,
  type PolicyView,
} from "@consentedge/schema";
import { isGateCookie, parseCookies, type RequestCookie } from "./cookies.ts";
import { alignState, decide, splitCookies, type Decisions } from "./decide.ts";
import { rightsSection } from "./pages/rights.ts";
import { TEXTS, type Texts } from "./pages/texts.ts";
import { readMergeState, type MergeState } from "./merge-state.ts";
import { partyCookie, resolveIdentity, type Identity } from "./party.ts";
import type { Runtime } from "./runtime.ts";
import { policyInForce, type PolicyBundle } from "./sources.ts";

/**
 * The identity merge on sign-in (protocol §7): a request that carries a visitor cookie and names
 * a person. Core decides the merge after a response; what it answered is acted on here, on a
 * later request. Once core has recorded the merge, the visitor is the account: the visitor
 * cookie goes and the account's state, with what the merge carried, is the party's.
 */
async function mergeOf(runtime: Runtime, identity: Identity): Promise<Session["merge"]> {
  const { party, visitor } = identity;
  if (!identity.assertion || !party || party.kind !== "person" || !visitor) return null;
  const state = await readMergeState(runtime, visitor.subject, party.subject);
  const secure = { secure: runtime.config.secure };
  if (state?.status === "merged") {
    identity.setCookies.push(visitorClearCookie(secure));
    if ((party.state?.consentVersion ?? 0) <= state.state.consentVersion) {
      party.state = refreshConsentState(state.state, {
        now: runtime.now,
        validityMs: runtime.site.validityMs,
      });
      identity.setCookies.push(await partyCookie(runtime, state.state));
    }
  } else if (state?.status === "answered") {
    identity.setCookies.push(visitorClearCookie(secure));
  }
  return { state };
}

/** What is known about one request. */
export interface Session {
  runtime: Runtime;
  request: Request;
  url: URL;
  cookies: RequestCookie[];
  /** The policy version in force; `null` when none is. */
  bundle: PolicyBundle | null;
  identity: Identity;
  /**
   * Where the identity merge of the request stands, when it carries a visitor cookie and names
   * a person: `undefined` if it was not begun.
   */
  merge: { state: MergeState | undefined } | null;
  decisions: Decisions;
  language: ConsentedgeSectionLanguage;
  texts: Texts;
}

/**
 * Opens the session of a request. `ask: false` keeps the middleware from asking the app's
 * identity path, for requests that only report.
 */
export async function openSession(
  runtime: Runtime,
  request: Request,
  options: { ask?: boolean } = {},
): Promise<Session> {
  const url = new URL(request.url);
  const cookies = parseCookies(request.headers.get("cookie"));
  const bundle = await policyInForce(runtime);
  // The app is asked who the request is for with the cookies an anonymous party may send.
  const anonymous = decide(request, bundle, null, runtime.site.rules);
  const forwardable = splitCookies(cookies, anonymous.declarations, anonymous.entitled).kept.filter(
    (cookie) => !isGateCookie(cookie.name),
  );
  const identity = await resolveIdentity(runtime, cookies, forwardable, options);
  const merge = await mergeOf(runtime, identity);
  if (identity.party?.state && bundle) {
    identity.party.state = alignState(identity.party.state, bundle.declarations);
  }
  const decisions = identity.party
    ? decide(request, bundle, identity.party, runtime.site.rules)
    : anonymous;
  const language = bundle?.language ?? "en";
  return {
    runtime,
    request,
    url,
    cookies,
    bundle,
    identity,
    merge,
    decisions,
    language,
    texts: TEXTS[language],
  };
}

/** The policy in force as rendered for the session's party (protocol §4). */
export function renderForSession(
  session: Session,
): { markdown: string; view: PolicyView } | undefined {
  if (!session.bundle) return undefined;
  const rendered = renderPolicy(session.bundle.policy, {
    variables: renderVariables(session.bundle.variables, session.runtime.site.rightsVariables),
    jurisdiction: session.decisions.jurisdiction,
    party: {
      choices: session.identity.party?.state?.grants ?? {},
      refused: session.decisions.refused,
    },
    // The deployment's rights sections come first; the middleware's general texts otherwise.
    rights: rightsSectionOf(
      session.runtime.site.rightsSections,
      rightsSection(session.runtime.config.portalUrl),
    ),
  });
  return rendered.ok ? rendered : undefined;
}

/**
 * A page to go back to, from the `return` parameter: a path of this site, never another site.
 * Anything else gives `/`.
 */
export function safeReturn(value: string | null | undefined, siteOrigin: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return "/";
  }
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000- \\]/.test(value)) return "/";
  try {
    const url = new URL(value, siteOrigin);
    return url.origin === siteOrigin ? `${url.pathname}${url.search}` : "/";
  } catch {
    return "/";
  }
}

/** The path of one of the middleware's pages with the page to return to. */
export function withReturn(path: string, returnTo: string): string {
  return `${path}?${RETURN_PARAMETER}=${encodeURIComponent(returnTo)}`;
}

/** The path of the consent page that returns to `returnTo`. */
export function consentPath(returnTo: string): string {
  return withReturn(GATE_WELL_KNOWN.consent, returnTo);
}

/**
 * True when a state-changing request comes from a page of this site: `Sec-Fetch-Site` says
 * `same-origin`, or, for a browser that does not send it, `Origin` is the site's own.
 */
export function fromThisSite(request: Request, siteOrigin: string): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  return request.headers.get("origin") === siteOrigin;
}
