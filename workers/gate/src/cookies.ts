/**
 * Cookie headers: reading `Cookie`, reading the name of a `Set-Cookie`, and the middleware's own
 * cookies (protocol §12, "Names").
 */
import {
  IDENTITY_COOKIE,
  IDENTITY_COOKIE_INSECURE,
  isOwnCookie,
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
  return isOwnCookie(name);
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

/** The host and each of its parent domains that has a dot; none for an IP address or a bare name. */
function domainsOf(host: string): string[] {
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return [];
  const labels = host.split(".");
  const domains: string[] = [];
  for (let index = 0; index < labels.length - 1; index += 1) {
    domains.push(labels.slice(index).join("."));
  }
  return domains;
}

/** `/` and each prefix of a path that ends before a `/`: the paths a cookie may default to. */
function pathsOf(path: string): string[] {
  const segments = path.split("/");
  const paths = ["/"];
  for (let index = 2; index < segments.length; index += 1) {
    paths.push(segments.slice(0, index).join("/"));
  }
  return [...new Set(paths)].filter((value) => /^\/[\x21-\x3A\x3C-\x7E]*$/.test(value));
}

/**
 * The `Set-Cookie` values that expire a cookie of the app by name (protocol §12, "Expiry"). The
 * middleware does not know the `Path` and `Domain` the cookie was set with, and a cookie with
 * another path or domain is another cookie. So it expires the name for the host and for each
 * parent domain, and for `/` and each prefix of the requested path. A browser ignores the ones
 * that name a cookie it does not hold.
 */
export function expireCookie(name: string, where: { host: string; path: string }): string[] {
  const values: string[] = [];
  for (const domain of ["", ...domainsOf(where.host).map((value) => `; Domain=${value}`)]) {
    for (const path of pathsOf(where.path))
      values.push(`${name}=; Path=${path}${domain}; Max-Age=0`);
  }
  return values;
}

/** What the middleware reads of a `Set-Cookie` header. */
export interface SetCookieParts {
  name: string;
  /** The host of the `Domain` attribute, normalised; absent without one. */
  domain?: string;
  /** The last `Path` attribute, when it is a path; absent without one. */
  path?: string;
}

/** Reads the name, domain and path of a `Set-Cookie` header value; `undefined` if it has no name. */
export function parseSetCookie(value: string): SetCookieParts | undefined {
  const [pair = "", ...rest] = value.split(";");
  const at = pair.indexOf("=");
  if (at <= 0) return undefined;
  const name = pair.slice(0, at).trim();
  if (name === "") return undefined;
  const parts: SetCookieParts = { name };
  for (const attribute of rest) {
    const [key = "", raw = ""] = attribute.split("=");
    const text = raw.trim();
    if (key.trim().toLowerCase() === "domain") {
      const domain = normalizeHost(text.replace(/^\./, ""));
      if (domain !== undefined) parts.domain = domain;
    }
    if (key.trim().toLowerCase() === "path" && /^\/[\x21-\x3A\x3C-\x7E]*$/.test(text)) {
      parts.path = text;
    }
  }
  return parts;
}

/**
 * The removal of a cookie as the middleware writes it itself (protocol §12, "Removing a
 * cookie"): nothing of the app's value is passed on but the name, the `Path` and the `Domain`.
 */
export function removalCookie(parts: SetCookieParts, secure: boolean): string {
  return `${parts.name}=; Max-Age=0${parts.path === undefined ? "" : `; Path=${parts.path}`}${
    parts.domain === undefined ? "" : `; Domain=${parts.domain}`
  }${secure ? "; Secure" : ""}`;
}
