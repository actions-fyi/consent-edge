/**
 * Cookie headers: reading `Cookie`, reading the name of a `Set-Cookie`, and the middleware's own
 * cookies (protocol §12, "Names").
 */
import {
  IDENTITY_COOKIE,
  IDENTITY_COOKIE_INSECURE,
  MAX_TOKEN_LIFETIME_SEC,
  normalizeHost,
  PARTY_COOKIE,
  PARTY_COOKIE_INSECURE,
  visitorCookieName,
} from "@consentedge/schema";

/** One cookie of a request. */
export interface RequestCookie {
  name: string;
  value: string;
}

/** Reads a `Cookie` header into its pairs, in order. A part without `=` is a value without name. */
export function parseCookies(header: string | null): RequestCookie[] {
  if (header === null) return [];
  const cookies: RequestCookie[] = [];
  for (const part of header.split(";")) {
    const text = part.trim();
    if (text === "") continue;
    const at = text.indexOf("=");
    cookies.push(
      at === -1
        ? { name: "", value: text }
        : { name: text.slice(0, at).trim(), value: text.slice(at + 1).trim() },
    );
  }
  return cookies;
}

/** Writes cookies back as a `Cookie` header value. */
export function formatCookies(cookies: readonly RequestCookie[]): string {
  return cookies
    .map((cookie) => (cookie.name === "" ? cookie.value : `${cookie.name}=${cookie.value}`))
    .join("; ");
}

/** The value of the first cookie with a name. */
export function cookieValue(cookies: readonly RequestCookie[], name: string): string | undefined {
  return cookies.find((cookie) => cookie.name === name)?.value;
}

/** The names of the middleware's three cookies on a site. */
export interface OwnCookieNames {
  visitor: string;
  party: string;
  identity: string;
}

/** The middleware's cookie names: with the `__Host-` prefix unless the site is `http:`. */
export function ownCookieNames(secure: boolean): OwnCookieNames {
  return {
    visitor: visitorCookieName(secure),
    party: secure ? PARTY_COOKIE : PARTY_COOKIE_INSECURE,
    identity: secure ? IDENTITY_COOKIE : IDENTITY_COOKIE_INSECURE,
  };
}

/** True for one of the middleware's three cookies, under either spelling. */
export function isGateCookie(name: string): boolean {
  return [true, false].some((secure) => Object.values(ownCookieNames(secure)).includes(name));
}

function attributes(maxAge: number, secure: boolean): string {
  return `Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * The `Set-Cookie` value of the identity cookie: the last identity assertion, or `none`. It
 * lasts as long as an assertion may, so the app is asked again after five minutes at most.
 */
export function identitySetCookie(value: string, secure: boolean, maxAge?: number): string {
  const age = Math.max(1, Math.min(maxAge ?? MAX_TOKEN_LIFETIME_SEC, MAX_TOKEN_LIFETIME_SEC));
  return `${ownCookieNames(secure).identity}=${value}; ${attributes(age, secure)}`;
}

/** The `Set-Cookie` value that removes the identity cookie. */
export function identityClearCookie(secure: boolean): string {
  return `${ownCookieNames(secure).identity}=; ${attributes(0, secure)}`;
}

/**
 * The `Set-Cookie` value that expires a cookie of the app by name. The middleware does not know
 * the path or domain it was set with; it expires the cookie for the whole host.
 */
export function expireCookie(name: string): string {
  return `${name}=; Path=/; Max-Age=0`;
}

/** What the middleware reads of a `Set-Cookie` header: the name, and the `Domain` if it has one. */
export interface SetCookieParts {
  name: string;
  /** The host of the `Domain` attribute, normalised; absent without one. */
  domain?: string;
}

/** Reads the name and domain of a `Set-Cookie` header value; `undefined` if it has no name. */
export function parseSetCookie(value: string): SetCookieParts | undefined {
  const [pair = "", ...rest] = value.split(";");
  const at = pair.indexOf("=");
  if (at <= 0) return undefined;
  const name = pair.slice(0, at).trim();
  if (name === "") return undefined;
  for (const attribute of rest) {
    const [key = "", raw = ""] = attribute.split("=");
    if (key.trim().toLowerCase() !== "domain") continue;
    const domain = normalizeHost(raw.trim().replace(/^\./, ""));
    if (domain !== undefined) return { name, domain };
  }
  return { name };
}
