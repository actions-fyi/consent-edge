/**
 * The middleware contract: header names, cookie names, well-known paths, the marker that tells
 * API requests from web pages, and the header of processed declarations (protocol §12).
 */
import { isDeclarationId, type DeclarationId } from "./identifiers.ts";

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
 * Request header in which the middleware passes the party's signed consent state to the app
 * (`signConsentToken`). The middleware removes any value a client sent (protocol §12).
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
} as const;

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

/** Lifetime of the visitor cookie: 180 days, renewed whenever the middleware sets it. */
export const VISITOR_COOKIE_MAX_AGE_SEC = 180 * 24 * 60 * 60;

/** The name patterns of the middleware's own cookies. They are decided before any declaration. */
export const OWN_COOKIE_PATTERNS = ["__Host-consentedge*", "consentedge*"] as const;

/** True for a cookie the middleware owns: it starts with one of the two visitor cookie names. */
export function isOwnCookie(name: string): boolean {
  return name.startsWith(VISITOR_COOKIE) || name.startsWith(VISITOR_COOKIE_INSECURE);
}

/** The visitor cookie's name for a site: with the `__Host-` prefix unless the site is `http:`. */
export function visitorCookieName(secure: boolean): string {
  return secure ? VISITOR_COOKIE : VISITOR_COOKIE_INSECURE;
}

/**
 * The `Set-Cookie` value that sets the visitor cookie (protocol §12): `Path=/`, `HttpOnly`,
 * `SameSite=Lax`, `Max-Age` of 180 days, `Secure` on an `https:` site, and no `Domain`. `token`
 * is the result of `signVisitorCookie`.
 */
export function visitorSetCookie(token: string, options: { secure: boolean }): string {
  const attributes = `Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE_SEC}; HttpOnly; SameSite=Lax`;
  return `${visitorCookieName(options.secure)}=${token}; ${attributes}${options.secure ? "; Secure" : ""}`;
}

/** The `Set-Cookie` value that removes the visitor cookie, for an erasure request. */
export function visitorClearCookie(options: { secure: boolean }): string {
  const attributes = "Path=/; Max-Age=0; HttpOnly; SameSite=Lax";
  return `${visitorCookieName(options.secure)}=; ${attributes}${options.secure ? "; Secure" : ""}`;
}

/** What the middleware does with a request it has to refuse or interrupt. */
export const REQUEST_KINDS_OF_CLIENT = ["page", "api"] as const;
/** `page`: a browser navigation that shows HTML. `api`: everything else. */
export type RequestKind = (typeof REQUEST_KINDS_OF_CLIENT)[number];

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
export function requestKind(
  method: string,
  headers: { get(name: string): string | null },
): RequestKind {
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
}

/**
 * Compares the declarations a response names with the route map and the party's entitlements
 * (protocol §12, "Verification"). Both lists are empty when the response fits.
 */
export function compareProcessed(
  processed: Iterable<DeclarationId>,
  reachable: Iterable<DeclarationId>,
  entitled: Iterable<DeclarationId>,
): ProcessedMismatch {
  const mapped = new Set(reachable);
  const allowed = new Set(entitled);
  const ids = [...new Set(processed)].toSorted();
  return {
    unmapped: ids.filter((id) => !mapped.has(id)),
    notEntitled: ids.filter((id) => !allowed.has(id)),
  };
}
