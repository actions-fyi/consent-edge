/**
 * What the middleware allows and blocks in the browser: cookies, local-storage keys, scripts and
 * hosts, and the Content-Security-Policy that follows from the consent state (protocol §12).
 */
import type { DeclarationDefinition } from "./declaration.ts";
import { isOwnCookie } from "./gate.ts";
import type { DeclarationId } from "./identifiers.ts";
import {
  hostPatternSpecificity,
  matchesHostPattern,
  matchesNamePattern,
  matchesScriptPattern,
  namePatternSpecificity,
  normalizeHost,
  parseScriptPattern,
  scriptSource,
  type HostPattern,
  type NamePattern,
  type ScriptPattern,
} from "./patterns.ts";

/** What a decision needs to know of a declaration. A declaration snapshot has it. */
export type EnforcedDeclaration = Pick<
  DeclarationDefinition,
  "id" | "cookies" | "storage" | "scripts" | "hosts"
>;

/** The outcome for a cookie name, a storage key, a script or a host. */
export const ENFORCEMENT_DECISIONS = [
  /** The middleware's own cookie. Never touched. */
  "own",
  /** A declaration the party is entitled to covers it. */
  "allowed",
  /**
   * A declaration the party is entitled to covers it, but not on this path: the path is in none
   * of the declaration's zones. Blocked here; not expired.
   */
  "outside_zone",
  /** Declarations cover it, but the party is entitled to none of them. Blocked. */
  "blocked",
  /** No declaration covers it. Blocked, and flagged as a finding. */
  "unknown",
] as const;
/** One of {@link ENFORCEMENT_DECISIONS}. */
export type EnforcementDecision = (typeof ENFORCEMENT_DECISIONS)[number];

/** A decision with the declaration and pattern it rests on. */
export interface Enforcement {
  decision: EnforcementDecision;
  /**
   * For `allowed`: the entitled declaration with the most specific matching pattern. For
   * `outside_zone`: the same among the declarations the party is entitled to elsewhere. For
   * `blocked`: the declaration with the most specific matching pattern. Ties go to the lower ID.
   */
  declaration?: DeclarationId;
  /** The pattern of that declaration that matched. */
  pattern?: string;
}

interface Candidate {
  declaration: DeclarationId;
  pattern: string;
  specificity: number;
}

/**
 * Who is entitled: on the request's path, and anywhere on the site (protocol §12). `elsewhere`
 * are the declarations the party is entitled to when zones are left aside (`entitledAnywhere`);
 * absent, nothing is `outside_zone`.
 */
interface Entitled {
  here: ReadonlySet<DeclarationId>;
  elsewhere: ReadonlySet<DeclarationId>;
}

function entitledSets(
  entitled: Iterable<DeclarationId>,
  elsewhere: Iterable<DeclarationId> | undefined,
): Entitled {
  return { here: new Set(entitled), elsewhere: new Set(elsewhere) };
}

function decideAmong(candidates: Candidate[], entitled: Entitled): Enforcement {
  if (candidates.length === 0) return { decision: "unknown" };
  const best = (list: Candidate[]): Candidate | undefined =>
    list.toSorted(
      (a, b) =>
        b.specificity - a.specificity ||
        (a.declaration < b.declaration ? -1 : a.declaration > b.declaration ? 1 : 0) ||
        (a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0),
    )[0];
  const allowed = best(candidates.filter((candidate) => entitled.here.has(candidate.declaration)));
  const outside = allowed
    ? undefined
    : best(candidates.filter((candidate) => entitled.elsewhere.has(candidate.declaration)));
  const chosen = allowed ?? outside ?? best(candidates);
  const decision: EnforcementDecision = allowed ? "allowed" : outside ? "outside_zone" : "blocked";
  return {
    decision,
    ...(chosen ? { declaration: chosen.declaration, pattern: chosen.pattern } : {}),
  };
}

function nameCandidates(
  declarations: readonly EnforcedDeclaration[],
  list: "cookies" | "storage",
  name: string,
): Candidate[] {
  return declarations.flatMap((declaration) =>
    declaration[list]
      .filter((pattern: NamePattern) => matchesNamePattern(pattern, name))
      .map((pattern) => ({
        declaration: declaration.id,
        pattern,
        specificity: namePatternSpecificity(pattern),
      })),
  );
}

/**
 * Decides a cookie name (protocol §12, "Cookies and storage"). The middleware's own cookies, by
 * their exact names, are `own`. Otherwise the name is `allowed` when a cookie pattern of a
 * declaration the party is entitled to on the request's path matches it; `outside_zone` when
 * only a declaration the party is entitled to elsewhere on the site does (`elsewhere`);
 * `blocked` when only patterns of other declarations match; and `unknown` when none matches.
 * Anything but `own` and `allowed` is removed from `Set-Cookie`, from the request that is
 * forwarded, and its write by a script is refused.
 *
 * `entitled` are the declarations the party is entitled to for the request's path, so that the
 * cookies of a declaration with zones are permitted only inside its zones. `elsewhere` are those
 * it is entitled to with zones left aside (`entitledAnywhere`).
 */
export function cookieDecision(
  name: string,
  declarations: readonly EnforcedDeclaration[],
  entitled: Iterable<DeclarationId>,
  elsewhere?: Iterable<DeclarationId>,
): Enforcement {
  if (isOwnCookie(name)) return { decision: "own" };
  return decideAmong(
    nameCandidates(declarations, "cookies", name),
    entitledSets(entitled, elsewhere),
  );
}

/** Decides a local-storage key, by the storage patterns, as {@link cookieDecision} does. */
export function storageDecision(
  key: string,
  declarations: readonly EnforcedDeclaration[],
  entitled: Iterable<DeclarationId>,
  elsewhere?: Iterable<DeclarationId>,
): Enforcement {
  return decideAmong(
    nameCandidates(declarations, "storage", key),
    entitledSets(entitled, elsewhere),
  );
}

/** A script tag as the middleware sees it in HTML. */
export interface ScriptTag {
  /** The `src` attribute; absent for an inline script. */
  src?: string | undefined;
  /** The value of the `data-consentedge-declaration` attribute, if the tag has one. */
  declaration?: string | undefined;
}

/**
 * Decides a script tag (protocol §12, "Scripts and hosts"), in this order:
 *
 * 1. A tag that names a declaration (`data-consentedge-declaration`) is `allowed` when the party
 *    is entitled to it on this path, `outside_zone` when it is entitled to it only elsewhere,
 *    `blocked` otherwise. This is how an inline script is tied to a declaration.
 * 2. An inline script without the attribute is `allowed`: it is part of the page.
 * 3. A script with a `src` is decided by the script patterns, as {@link cookieDecision} decides
 *    by cookie patterns. A `src` that is not an `http:` or `https:` URL is `unknown`.
 *
 * A script tag that is not `allowed` is removed from the HTML.
 */
export function scriptDecision(
  tag: ScriptTag,
  pageUrl: string,
  declarations: readonly EnforcedDeclaration[],
  entitled: Iterable<DeclarationId>,
  elsewhere?: Iterable<DeclarationId>,
): Enforcement {
  const allowed = entitledSets(entitled, elsewhere);
  if (tag.declaration !== undefined) {
    const { declaration } = tag;
    if (allowed.here.has(declaration)) return { decision: "allowed", declaration };
    return {
      decision: allowed.elsewhere.has(declaration) ? "outside_zone" : "blocked",
      declaration,
    };
  }
  if (tag.src === undefined) return { decision: "allowed" };
  const source = scriptSource(tag.src, pageUrl);
  if (!source) return { decision: "unknown" };
  const candidates = declarations.flatMap((declaration) =>
    declaration.scripts
      .filter((pattern: ScriptPattern) => matchesScriptPattern(pattern, source))
      .map((pattern) => ({
        declaration: declaration.id,
        pattern,
        specificity: pattern.replaceAll("*", "").length,
      })),
  );
  return decideAmong(candidates, allowed);
}

/**
 * Decides an outbound host (protocol §12): `allowed` when a host pattern of a declaration the
 * party is entitled to on this path matches it, or the host pattern of one of its script
 * patterns does; `outside_zone` when only a declaration it is entitled to elsewhere does;
 * `blocked` when only other declarations match; `unknown` when none does.
 */
export function hostDecision(
  host: string,
  declarations: readonly EnforcedDeclaration[],
  entitled: Iterable<DeclarationId>,
  elsewhere?: Iterable<DeclarationId>,
): Enforcement {
  const candidates = declarations.flatMap((declaration) =>
    [...declaration.hosts, ...scriptHosts(declaration.scripts)]
      .filter((pattern: HostPattern) => matchesHostPattern(pattern, host))
      .map((pattern) => ({
        declaration: declaration.id,
        pattern,
        specificity: hostPatternSpecificity(pattern),
      })),
  );
  return decideAmong(candidates, entitledSets(entitled, elsewhere));
}

function unique(values: string[]): string[] {
  return [...new Set(values)].toSorted();
}

function scriptHosts(patterns: readonly ScriptPattern[]): HostPattern[] {
  return patterns.flatMap((pattern) => {
    const parsed = parseScriptPattern(pattern);
    return typeof parsed === "string" || parsed.host === null ? [] : [parsed.host];
  });
}

/** What the middleware expires in the browser for a party. */
export interface ExpiryScope {
  /** The cookies among those present that must be expired, sorted. */
  cookies: string[];
  /** The local-storage keys among those present that must be removed, sorted. */
  storage: string[];
  /**
   * The patterns of the declarations the party is not entitled to, for the page script: a name
   * that matches one, and that no pattern of an entitled declaration matches, is removed.
   */
  patterns: { cookies: NamePattern[]; storage: NamePattern[] };
}

/**
 * What to expire for a party (protocol §12, "Cookies and storage"). It follows from the
 * entitlements alone, not from one kind of record: a cookie or storage key goes when its decision
 * is `blocked`, that is when declarations cover it and the party is entitled to none of them.
 * One rule therefore covers a withdrawal, a decline after a grant, a declaration that lost a
 * dependency, an expired or outdated grant and a declaration the signal refuses. The
 * middleware's own cookies stay. A name no declaration covers is not expired here: it is removed
 * from requests and flagged. An erasure request removes everything instead.
 *
 * Zones do not expire anything: pass the declarations the party is entitled to with zones left
 * aside (`entitledAnywhere`). A cookie of a declaration with zones stays in the browser while
 * the party is outside the zone; it is only kept from the app there (`outside_zone`).
 */
export function expiryScope(input: {
  declarations: readonly EnforcedDeclaration[];
  /** The declarations the party is entitled to anywhere on the site (`entitledAnywhere`). */
  entitled: Iterable<DeclarationId>;
  /** The names of the cookies the request carried. */
  cookies?: Iterable<string>;
  /** The local-storage keys the page reports. */
  storage?: Iterable<string>;
}): ExpiryScope {
  const entitled = entitledSets(input.entitled, undefined);
  const others = input.declarations.filter((declaration) => !entitled.here.has(declaration.id));
  const expire = (names: Iterable<string> | undefined, list: "cookies" | "storage"): string[] =>
    [...new Set(names)]
      .filter(
        (name) =>
          !(list === "cookies" && isOwnCookie(name)) &&
          decideAmong(nameCandidates(input.declarations, list, name), entitled).decision ===
            "blocked",
      )
      .toSorted();
  const patterns = (list: "cookies" | "storage"): NamePattern[] =>
    [...new Set(others.flatMap((declaration) => declaration[list]))].toSorted();
  return {
    cookies: expire(input.cookies, "cookies"),
    storage: expire(input.storage, "storage"),
    patterns: { cookies: patterns("cookies"), storage: patterns("storage") },
  };
}

/**
 * True when a `Set-Cookie` value, or a string assigned to `document.cookie`, removes its cookie
 * instead of setting one (protocol §12, "Cookies and storage"). Browsers use the last `Max-Age`
 * attribute, and `Max-Age` before `Expires`; so does this:
 *
 * 1. If the value has a `Max-Age`, the last one decides: it removes when it is an integer (digits
 *    with an optional leading minus) that is zero or negative. A `Max-Age` that is not an
 *    integer is ignored by browsers and does not count.
 * 2. Otherwise the last `Expires` decides: it removes when it is a date that is not after `now`.
 * 3. Otherwise the value sets a cookie.
 */
export function removesCookie(value: string, now: number): boolean {
  let maxAge: number | undefined;
  let expires: number | undefined;
  for (const attribute of value.split(";").slice(1)) {
    const at = attribute.indexOf("=");
    if (at === -1) continue;
    const key = attribute.slice(0, at).trim().toLowerCase();
    const text = attribute.slice(at + 1).trim();
    if (key === "max-age" && /^-?[0-9]+$/.test(text)) maxAge = Number(text);
    if (key === "expires") {
      const time = Date.parse(text);
      expires = Number.isNaN(time) ? undefined : time;
    }
  }
  if (maxAge !== undefined) return maxAge <= 0;
  return expires !== undefined && expires <= now;
}

/** The two modes of the Content-Security-Policy. A site starts in `report-only`. */
export const CSP_MODES = ["report-only", "enforce"] as const;
/** One of {@link CSP_MODES}. */
export type CspMode = (typeof CSP_MODES)[number];

/** The name of the reporting endpoint the policy names in `report-to`. */
export const CSP_REPORT_GROUP = "consentedge";

/** Input of {@link computeCsp}. */
export interface CspInput {
  declarations: readonly EnforcedDeclaration[];
  /** The declarations the party is entitled to. */
  entitled: Iterable<DeclarationId>;
  mode: CspMode;
  /** Where reports go: the middleware's report path, or an absolute URL. */
  reportUri: string;
  /**
   * The nonce the middleware puts on the inline scripts it keeps. Without one, inline scripts
   * are allowed with `'unsafe-inline'`.
   */
  nonce?: string | undefined;
}

/** The headers of {@link computeCsp}. */
export interface CspHeaders {
  /** Header name and value pairs to set on the response. */
  headers: [name: string, value: string][];
  /** The hosts the policy allows connections to, sorted. */
  hosts: HostPattern[];
  /** The hosts the policy allows scripts from, sorted. */
  scriptHosts: HostPattern[];
}

/**
 * Computes the Content-Security-Policy of a response from the party's consent state (protocol
 * §12, "Scripts and hosts"). The browser then blocks every host no declaration the party is
 * entitled to allows, including for scripts that other scripts inject.
 *
 * - `hosts`: the host patterns of the entitled declarations. `scriptHosts`: the host patterns of
 *   their script patterns. A script pattern's path is not part of the policy; it is applied to
 *   script tags (`scriptDecision`).
 * - `default-src 'self' data: blob:` and `hosts` and `scriptHosts`.
 * - `script-src 'self'`, then `'nonce-<nonce>'` or `'unsafe-inline'`, then `scriptHosts`.
 * - `style-src 'self' 'unsafe-inline'` and `hosts` and `scriptHosts`.
 * - `report-uri <reportUri>` and `report-to consentedge`.
 *
 * The header is `Content-Security-Policy-Report-Only` in the mode `report-only` and
 * `Content-Security-Policy` in the mode `enforce`. `Reporting-Endpoints` names the report URL for
 * `report-to`. Lists are sorted, so equal states give equal headers.
 */
export function computeCsp(input: CspInput): CspHeaders {
  if (input.nonce !== undefined && !/^[A-Za-z0-9+/_-]{16,}={0,2}$/.test(input.nonce)) {
    throw new TypeError("Not a nonce");
  }
  if (/[\s;,"']/.test(input.reportUri)) throw new TypeError("Not a report URI");
  const entitled = new Set(input.entitled);
  const declarations = input.declarations.filter((declaration) => entitled.has(declaration.id));
  const hosts = unique(declarations.flatMap((declaration) => declaration.hosts));
  const scripts = unique(declarations.flatMap((declaration) => scriptHosts(declaration.scripts)));
  const all = unique([...hosts, ...scripts]);
  const directives = [
    ["default-src", "'self'", "data:", "blob:", ...all],
    [
      "script-src",
      "'self'",
      input.nonce === undefined ? "'unsafe-inline'" : `'nonce-${input.nonce}'`,
      ...scripts,
    ],
    ["style-src", "'self'", "'unsafe-inline'", ...all],
    ["report-uri", input.reportUri],
    ["report-to", CSP_REPORT_GROUP],
  ];
  return {
    headers: [
      [
        input.mode === "enforce"
          ? "Content-Security-Policy"
          : "Content-Security-Policy-Report-Only",
        directives.map((directive) => directive.join(" ")).join("; "),
      ],
      ["Reporting-Endpoints", `${CSP_REPORT_GROUP}="${input.reportUri}"`],
    ],
    hosts,
    scriptHosts: scripts,
  };
}

/** A host as a finding names it: normalised, or `undefined` when it is not a DNS name. */
export function findingHost(url: string): string | undefined {
  try {
    return normalizeHost(new URL(url).hostname);
  } catch {
    return normalizeHost(url);
  }
}
