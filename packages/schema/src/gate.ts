/**
 * The middleware contract: header names, cookie names, well-known paths, the marker that tells
 * API requests from web pages, and the header of processed declarations (protocol §12).
 */
import { consentValidityMs, type ConsentState } from "./consent.ts";
import { isDeclarationId, type DeclarationId } from "./identifiers.ts";
import { OWN_COOKIE_PATTERNS } from "./own-section.ts";

export { OWN_COOKIE_PATTERNS };

/**
 * Response header in which the app states who the request's party is: an identity assertion
 * (`signIdentityAssertion`), or {@link IDENTITY_NONE} when nobody is signed in. The middleware
 * removes it before the response leaves (protocol §12).
 */
export const IDENTITY_HEADER = "Consentedge-Identity";
/** The value of {@link IDENTITY_HEADER} that says nobody is signed in. */
export const IDENTITY_NONE = "none";

/**
 * Response header in which the app lists the declarations the request actually processed. The
 * middleware removes it and compares it with the route map (protocol §12).
 */
export const PROCESSED_HEADER = "Consentedge-Processed";

/**
 * Request header in which the middleware passes the party's signed consent state, its
 * jurisdiction and the declarations it is entitled to, to the app (`signConsentToken`). The
 * middleware removes any value a client sent (protocol §12).
 */
export const CONSENT_HEADER = "Consentedge-Consent";

/** Everything the middleware and an app reserve under one site starts with this path. */
export const WELL_KNOWN_PREFIX = "/.well-known/consentedge/";

/** Paths the app serves for the middleware (protocol §12). */
export const APP_WELL_KNOWN = {
  /** The policy: `text/markdown; charset=utf-8`. */
  privacy: "/.well-known/consentedge/PRIVACY.md",
  /** The route map: `application/json` (protocol §13). */
  routeMap: "/.well-known/consentedge/routes.json",
  /**
   * The identity of the request's party, for the cookies the middleware forwards:
   * `{ assertion }`. The middleware asks when it holds no valid assertion.
   */
  identity: "/.well-known/consentedge/identity",
} as const;

/** Paths the middleware answers itself and never forwards (protocol §12). */
export const GATE_WELL_KNOWN = {
  /** The middleware's public keys, as a JWKS. */
  jwks: "/.well-known/consentedge/gate-jwks.json",
  /** The consent page, and the endpoint the page posts choices to. */
  consent: "/.well-known/consentedge/consent",
  /** The policy as served to this party. */
  policy: "/.well-known/consentedge/policy",
  /** The identity merge prompt, and the endpoint it posts answers to. */
  merge: "/.well-known/consentedge/merge",
  /** Where browsers send Content-Security-Policy reports. */
  cspReport: "/.well-known/consentedge/csp-report",
  /** Where the page script reports blocked cookie and storage writes. */
  report: "/.well-known/consentedge/report",
  /**
   * Where core tells the middleware that records of subjects changed: a signed `sync.poke`
   * webhook, the one the app gets (protocol §11, "Webhooks").
   */
  poke: "/.well-known/consentedge/poke",
  /** The page script that intercepts cookie and local-storage writes. */
  script: "/.well-known/consentedge/gate.js",
} as const;

/** The name of the query parameter that carries the page to return to after a choice. */
export const RETURN_PARAMETER = "return";

/**
 * The name of the query parameter of the consent page that names one declaration the party
 * asks for itself: one Global Privacy Control refuses (protocol §8, "Global Privacy Control"),
 * or one the party declined or withdrew (protocol §12, "Changing a choice"). The page then
 * offers exactly that declaration, unselected.
 */
export const SWITCH_PARAMETER = "switch";

/**
 * The attribute by which an app ties an inline script, or any script tag, to a declaration:
 * `<script data-consentedge-declaration="performance-tracking">`. The middleware removes the tag
 * unless the party is entitled to the declaration (protocol §12).
 */
export const SCRIPT_DECLARATION_ATTRIBUTE = "data-consentedge-declaration";

/** Media type of a served `PRIVACY.md`. */
export const PRIVACY_MD_CONTENT_TYPE = "text/markdown; charset=utf-8";

/**
 * Name of the anonymous visitor cookie on an `https:` site. The `__Host-` prefix binds it to the
 * site's exact host (protocol §12).
 */
export const VISITOR_COOKIE = "__Host-consentedge";
/** Name of the visitor cookie on a plain `http:` site, which is the local machine only. */
export const VISITOR_COOKIE_INSECURE = "consentedge";
/** Name of the cookie in which the middleware keeps the last identity assertion. */
export const IDENTITY_COOKIE = "__Host-consentedge-identity";
/** {@link IDENTITY_COOKIE} on a plain `http:` site. */
export const IDENTITY_COOKIE_INSECURE = "consentedge-identity";

/**
 * Name of the cookie in which the middleware keeps the signed consent state of the signed-in
 * party, so that a page view needs no call to core (protocol §12).
 */
export const PARTY_COOKIE = "__Host-consentedge-party";
/** {@link PARTY_COOKIE} on a plain `http:` site. */
export const PARTY_COOKIE_INSECURE = "consentedge-party";

const MS_PER_SECOND = 1000;

/**
 * The lifetime of the visitor cookie in seconds (protocol §12): the site's validity, counted
 * from the visitor's last answer (`answered.at` of its state), less what has passed since. So
 * the cookie ends when the consent in it does. 0 when the validity has run out or the state
 * holds no answer: the middleware then removes the cookie ({@link visitorClearCookie}).
 *
 * Throws a `TypeError` if `validity` is not an ISO 8601 duration.
 */
export function visitorCookieMaxAge(
  state: Pick<ConsentState, "answered">,
  validity: string | undefined,
  now: Date | number,
): number {
  if (state.answered === null) return 0;
  const end = Date.parse(state.answered.at) + consentValidityMs(validity);
  return Math.max(0, Math.ceil((end - new Date(now).getTime()) / MS_PER_SECOND));
}
/** Lifetime of the party cookie: one hour. The middleware renews it from core after responses. */
export const PARTY_COOKIE_MAX_AGE_SEC = 60 * 60;

/**
 * True for a cookie the middleware owns: exactly one of its three cookies, under either spelling
 * ({@link OWN_COOKIE_PATTERNS}). A name that only starts like one is not the middleware's.
 */
export function isOwnCookie(name: string): boolean {
  return (OWN_COOKIE_PATTERNS as readonly string[]).includes(name);
}

function setCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  const attributes = `Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`;
  return `${name}=${value}; ${attributes}${secure ? "; Secure" : ""}`;
}

/** The visitor cookie's name for a site: with the `__Host-` prefix unless the site is `http:`. */
export function visitorCookieName(secure: boolean): string {
  return secure ? VISITOR_COOKIE : VISITOR_COOKIE_INSECURE;
}

/**
 * The `Set-Cookie` value that sets the visitor cookie (protocol §12): `Path=/`, `HttpOnly`,
 * `SameSite=Lax`, `Secure` on an `https:` site, no `Domain`, and the `Max-Age` given:
 * {@link visitorCookieMaxAge}, a whole number of seconds above 0. `token` is the result of
 * `signVisitorCookie` with the same lifetime. The cookie is set only when the visitor makes a
 * choice. Throws a `RangeError` for another `maxAge`.
 */
export function visitorSetCookie(
  token: string,
  options: { secure: boolean; maxAge: number },
): string {
  if (!Number.isSafeInteger(options.maxAge) || options.maxAge <= 0) {
    throw new RangeError("The lifetime of the visitor cookie is a whole number of seconds above 0");
  }
  return setCookie(visitorCookieName(options.secure), token, options.maxAge, options.secure);
}

/** The `Set-Cookie` value that removes the visitor cookie, for an erasure request. */
export function visitorClearCookie(options: { secure: boolean }): string {
  return setCookie(visitorCookieName(options.secure), "", 0, options.secure);
}

/** The `Set-Cookie` value that sets the party cookie; `token` is the result of `signPartyCookie`. */
export function partySetCookie(token: string, options: { secure: boolean }): string {
  return setCookie(
    options.secure ? PARTY_COOKIE : PARTY_COOKIE_INSECURE,
    token,
    PARTY_COOKIE_MAX_AGE_SEC,
    options.secure,
  );
}

/** The `Set-Cookie` value that removes the party cookie: at sign-out and for an erasure request. */
export function partyClearCookie(options: { secure: boolean }): string {
  return setCookie(options.secure ? PARTY_COOKIE : PARTY_COOKIE_INSECURE, "", 0, options.secure);
}

/** The two kinds of requests the middleware tells apart. */
export const CLIENT_REQUEST_KINDS = ["page", "api"] as const;
/** `page`: a browser navigation that shows HTML. `api`: everything else. */
export type ClientRequestKind = (typeof CLIENT_REQUEST_KINDS)[number];

function acceptsHtml(accept: string | null): boolean {
  if (accept === null) return false;
  return accept.split(",").some((range) => {
    const [type, ...parameters] = range.split(";").map((part) => part.trim().toLowerCase());
    if (type !== "text/html" && type !== "application/xhtml+xml") return false;
    const quality = parameters.find((parameter) => parameter.startsWith("q="));
    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}

/**
 * Tells a web page request from an API request (protocol §12). A page gets the consent page or a
 * warning; an API request gets a problem.
 *
 * 1. If the request has `Sec-Fetch-Mode`: it is a page exactly when the value is `navigate`.
 * 2. Otherwise it is a page when the method is `GET` or `HEAD` and `Accept` lists `text/html` or
 *    `application/xhtml+xml` by name with a quality above 0. A wildcard does not count.
 * 3. Everything else is an API request.
 */
export function clientRequestKind(
  method: string,
  headers: { get(name: string): string | null },
): ClientRequestKind {
  const mode = headers.get("Sec-Fetch-Mode");
  if (mode !== null && mode.trim() !== "") {
    return mode.trim().toLowerCase() === "navigate" ? "page" : "api";
  }
  const upper = method.toUpperCase();
  return (upper === "GET" || upper === "HEAD") && acceptsHtml(headers.get("Accept"))
    ? "page"
    : "api";
}

/**
 * The value of the `Consentedge-Processed` header: the declaration IDs, each once, sorted
 * ascending, joined by `, `. No declarations give the empty string. Throws a `TypeError` for an
 * invalid ID.
 */
export function formatProcessed(declarations: Iterable<DeclarationId>): string {
  const ids = [...new Set(declarations)];
  for (const id of ids) if (!isDeclarationId(id)) throw new TypeError("Not a declaration ID");
  return ids.toSorted().join(", ");
}

/** What a `Consentedge-Processed` header says. */
export interface ProcessedHeader {
  /** The declarations named, each once, sorted. */
  declarations: DeclarationId[];
  /** How many entries were not declaration IDs. They are dropped, not repeated. */
  invalid: number;
}

/**
 * Reads a `Consentedge-Processed` header (protocol §12): entries separated by commas, spaces and
 * tabs around them ignored, empty entries skipped. `undefined` when the header is absent: the
 * app did not say, which is different from saying that nothing was processed.
 */
export function parseProcessed(value: string | null | undefined): ProcessedHeader | undefined {
  if (value === null || value === undefined) return undefined;
  const declarations = new Set<DeclarationId>();
  let invalid = 0;
  for (const entry of value.split(",")) {
    const id = entry.trim();
    if (id === "") continue;
    if (isDeclarationId(id)) declarations.add(id);
    else invalid += 1;
  }
  return { declarations: [...declarations].toSorted(), invalid };
}

/** How the declarations a response names relate to what its route may reach and its party allows. */
export interface ProcessedMismatch {
  /** Processed, but the route map does not list them for the route: drift. */
  unmapped: DeclarationId[];
  /** Processed although the party is not entitled to them. */
  notEntitled: DeclarationId[];
  /** Processed on a path that is in none of their zones. Empty when `active` was not given. */
  outsideZone: DeclarationId[];
}

/**
 * Compares the declarations a response names with the route map and the party's entitlements
 * (protocol §12, "Verification"). All lists are empty when the response fits. `active` are the
 * declarations that are active on the request's path (`activeDeclarations`); a processed
 * declaration that is not among them ran outside its zones. Such a declaration is listed there
 * and not also as not entitled.
 */
export function compareProcessed(
  processed: Iterable<DeclarationId>,
  reachable: Iterable<DeclarationId>,
  entitled: Iterable<DeclarationId>,
  active?: Iterable<DeclarationId>,
): ProcessedMismatch {
  const mapped = new Set(reachable);
  const allowed = new Set(entitled);
  const ids = [...new Set(processed)].toSorted();
  const inZone = active === undefined ? undefined : new Set(active);
  const outsideZone = inZone === undefined ? [] : ids.filter((id) => !inZone.has(id));
  return {
    unmapped: ids.filter((id) => !mapped.has(id)),
    notEntitled: ids.filter((id) => !allowed.has(id) && !outsideZone.includes(id)),
    outsideZone,
  };
}

/** What the middleware does with a request before forwarding it. */
export type RouteAction =
  /** Forward the request to the app. */
  | { action: "forward" }
  /** A page that needs consent the party must be asked for now: serve the consent page. */
  | { action: "consent_page"; declarations: DeclarationId[] }
  /** An API request that needs consent: answer `consentRequiredProblem`. */
  | { action: "refuse"; declarations: DeclarationId[] }
  /** A page that needs a permission no approved version offers: forward, and warn the user. */
  | { action: "warn"; declarations: DeclarationId[] }
  /** An API request that needs such a permission: answer `declarationNotOfferedProblem`. */
  | { action: "fail"; declarations: DeclarationId[] };

/** The reasons of a failing decision that do not stop a request: the app leaves the feature out. */
const NOT_AVAILABLE_REASONS: ReadonlySet<string> = new Set(["not_in_jurisdiction", "outside_zone"]);

/**
 * Decides what the middleware does with a request before forwarding it (protocol §12,
 * "Validation"), from the decisions for the declarations its route can reach (`decideAll` or
 * `entitled` with the request's path, filtered to `declarationsForRequest`).
 *
 * 1. If a declaration is not offered by the version in force: an API request fails; a page is
 *    forwarded with a warning.
 * 2. Otherwise, if an answer is missing for a declaration the route can reach (any reason but
 *    `not_in_jurisdiction` and `outside_zone`): an API request is refused, inside a zone as
 *    everywhere. That covers a required declaration of a zone that was not presented yet.
 * 3. A page gets the consent page when the party must be asked at this visit: `ask` is what the
 *    consent page would present when a prompt is needed (`present` of `promptDecision` for the
 *    request's path), and empty when it is not. The page is interrupted when one of the missing
 *    declarations is in `ask`, or when `entry` is not empty: `entry` are the declarations with
 *    zones the party has not answered (`entry` of `promptDecision`), and they are asked at the
 *    entry of the zone, whatever the route reaches. Otherwise the page is forwarded and the app
 *    leaves the feature out. That covers a party that declined or withdrew, a declaration the
 *    signal refuses, one the party cannot consent to, and one whose dependency is refused. A
 *    party is never sent to the consent page for a declaration it has answered for the policy
 *    version in force.
 * 4. Otherwise the request is forwarded. A declaration that is not available in the party's
 *    jurisdiction, or not active on the path, does not stop the request: the app leaves the
 *    feature out.
 */
export function routeAction(
  kind: ClientRequestKind,
  decisions: readonly { declaration: DeclarationId; entitled: boolean; reason: string }[],
  ask: readonly DeclarationId[],
  entry: readonly DeclarationId[] = [],
): RouteAction {
  const failing = decisions.filter((decision) => !decision.entitled);
  const ids = (reasons: (reason: string) => boolean): DeclarationId[] =>
    failing
      .filter((decision) => reasons(decision.reason))
      .map((decision) => decision.declaration)
      .toSorted();
  const notOffered = ids((reason) => reason === "declaration_not_offered");
  if (notOffered.length > 0) {
    return { action: kind === "api" ? "fail" : "warn", declarations: notOffered };
  }
  const missing = ids((reason) => !NOT_AVAILABLE_REASONS.has(reason));
  if (kind === "api") {
    return missing.length === 0
      ? { action: "forward" }
      : { action: "refuse", declarations: missing };
  }
  const asked = [...new Set([...missing.filter((id) => ask.includes(id)), ...entry])].toSorted();
  if (asked.length === 0) return { action: "forward" };
  return { action: "consent_page", declarations: asked };
}
