/**
 * The pattern languages of a declaration (protocol §3, "Patterns"): name patterns for cookie names
 * and local-storage keys, host patterns for outbound hosts, script patterns for script sources.
 */
import * as v from "valibot";

/** Longest name pattern, in characters. */
export const MAX_NAME_PATTERN_LENGTH = 128;

const PATTERN_CHARACTERS = /^[!-+--~]+$/;

/** A name pattern, e.g. `_perf_*` or `session`. */
export type NamePattern = string;

/**
 * Says why a string is not a name pattern, or `null` if it is one (protocol §3):
 *
 * - 1 to 128 characters, each a printable ASCII character (U+0021 to U+007E) other than `,`;
 * - `*` is the wildcard; two wildcards never stand next to each other;
 * - at least one character is not a wildcard, so that no pattern matches every name.
 */
export function namePatternProblem(value: string): string | null {
  if (value.length === 0) return "A name pattern is not empty";
  if (value.length > MAX_NAME_PATTERN_LENGTH) {
    return `A name pattern has at most ${MAX_NAME_PATTERN_LENGTH} characters`;
  }
  if (!PATTERN_CHARACTERS.test(value)) {
    return "A name pattern consists of printable ASCII characters without spaces and commas";
  }
  if (value.includes("**")) return "Two wildcards must not stand next to each other";
  if (value.replaceAll("*", "").length === 0) {
    return "A name pattern needs at least one character that is not a wildcard";
  }
  return null;
}

/** True for a well-formed name pattern (protocol §3). */
export function isNamePattern(value: unknown): value is NamePattern {
  return typeof value === "string" && namePatternProblem(value) === null;
}

/** Valibot schema for a name pattern (protocol §3). */
export const NamePatternSchema = v.pipe(
  v.string(),
  v.check((value: string) => isNamePattern(value), "Expected a name pattern such as _perf_*"),
);

/**
 * True when a pattern matches a name (protocol §3). The whole name must match. `*` matches any
 * sequence of UTF-16 code units, including the empty one; every other character matches itself.
 * The comparison is by code unit: case matters, and nothing is normalised or decoded. A name
 * with characters a pattern cannot contain (a space, a comma, non-ASCII) is matched only where a
 * wildcard covers them.
 *
 * Throws a `TypeError` if the pattern is not well-formed.
 */
export function matchesNamePattern(pattern: NamePattern, name: string): boolean {
  if (!isNamePattern(pattern)) throw new TypeError("Not a name pattern");
  const parts = pattern.split("*");
  const first = parts[0] ?? "";
  if (parts.length === 1) return name === first;
  const last = parts.at(-1) ?? "";
  if (name.length < first.length + last.length) return false;
  if (!name.startsWith(first) || !name.endsWith(last)) return false;
  // The middle parts are found left to right, each at its earliest position: if any assignment
  // of the wildcards matches, this one does.
  let position = first.length;
  const end = name.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = name.indexOf(part, position);
    if (found === -1 || found + part.length > end) return false;
    position = found + part.length;
  }
  return true;
}

/**
 * How specific a pattern is: the number of its characters that are not wildcards. Where several
 * patterns match one name, the most specific one is named (protocol §9, "Cookies and storage").
 */
export function namePatternSpecificity(pattern: NamePattern): number {
  return pattern.replaceAll("*", "").length;
}

/** A host pattern, e.g. `api.example.com` or `*.example.com`. */
export type HostPattern = string;

const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);

/** True for a host name as patterns and matching know it: lowercase DNS labels, at most 253 characters. */
function isHostName(value: string): boolean {
  return value.length <= 253 && HOST_NAME.test(value) && !/^[0-9.]+$/.test(value);
}

/**
 * Says why a string is not a host pattern, or `null` if it is one (protocol §3):
 *
 * - a lowercase DNS name of at most 253 characters, labels of `a-z 0-9 -`: an exact host;
 * - or `*.` followed by such a name: every subdomain of it, at any depth, but not the name itself.
 *
 * No scheme, no port, no path, no IP address, and no wildcard anywhere else.
 */
export function hostPatternProblem(value: string): string | null {
  const name = value.startsWith("*.") ? value.slice(2) : value;
  if (name.includes("*")) return "A wildcard is allowed only as the leading *.";
  if (!isHostName(name)) return "Expected a host such as api.example.com or *.example.com";
  return null;
}

/** True for a well-formed host pattern (protocol §3). */
export function isHostPattern(value: unknown): value is HostPattern {
  return typeof value === "string" && hostPatternProblem(value) === null;
}

/** Valibot schema for a host pattern (protocol §3). */
export const HostPatternSchema = v.pipe(
  v.string(),
  v.check((value: string) => isHostPattern(value), "Expected a host pattern such as *.example.com"),
);

/**
 * A host as matching sees it (protocol §3): lowercase, without a port and without a final dot.
 * `undefined` for anything that is not a DNS name: an IP address, an empty string, other
 * characters. Such a host matches no pattern.
 */
export function normalizeHost(host: string): string | undefined {
  let name = host.trim().toLowerCase();
  if (name.startsWith("[")) return undefined;
  name = name.replace(/:\d{1,5}$/, "").replace(/\.$/, "");
  return isHostName(name) ? name : undefined;
}

/**
 * True when a host pattern matches a host (protocol §3). The host is normalised first
 * ({@link normalizeHost}). An exact pattern matches the equal host only. `*.example.com` matches
 * `a.example.com` and `a.b.example.com`, not `example.com` and not `badexample.com`.
 *
 * Throws a `TypeError` if the pattern is not well-formed.
 */
export function matchesHostPattern(pattern: HostPattern, host: string): boolean {
  if (!isHostPattern(pattern)) throw new TypeError("Not a host pattern");
  const name = normalizeHost(host);
  if (name === undefined) return false;
  if (!pattern.startsWith("*.")) return name === pattern;
  const suffix = pattern.slice(1);
  return name.length > suffix.length && name.endsWith(suffix);
}

/** How specific a host pattern is: exact patterns first, then the longer name. */
export function hostPatternSpecificity(pattern: HostPattern): number {
  return pattern.startsWith("*.") ? pattern.length - 2 : 1000 + pattern.length;
}

/** A script pattern, e.g. `cdn.example.com`, `*.example.com/tags/*.js` or `/assets/perf-*.js`. */
export type ScriptPattern = string;

/** The two parts of a script pattern. */
export interface ParsedScriptPattern {
  /** The host pattern; `null` for a script of the page's own origin. */
  host: HostPattern | null;
  /** The name pattern for the URL's path, starting with `/`; `null` for every path of the host. */
  path: NamePattern | null;
}

/**
 * Parses a script pattern (protocol §3), or says why it is none. The forms:
 *
 * - `<host pattern>`: every script of the host.
 * - `<host pattern>/<path pattern>`: the scripts of the host whose path matches.
 * - `/<path pattern>`: the scripts of the page's own origin whose path matches.
 *
 * The path pattern is a name pattern that is matched against the whole path of the script's URL,
 * with its leading `/`; `*` also matches `/`. Query and fragment are not looked at.
 */
export function parseScriptPattern(value: string): ParsedScriptPattern | string {
  if (value.length > MAX_NAME_PATTERN_LENGTH + 256) return "A script pattern is too long";
  const slash = value.indexOf("/");
  const host = slash === -1 ? value : value.slice(0, slash);
  const path = slash === -1 ? null : value.slice(slash);
  if (host === "" && path === null) return "A script pattern is not empty";
  if (host !== "") {
    const problem = hostPatternProblem(host);
    if (problem !== null) return problem;
  }
  if (path !== null) {
    const problem = namePatternProblem(path);
    if (problem !== null) return problem;
    if (/[?#]/.test(path)) return "A script pattern has no query and no fragment";
  }
  return { host: host === "" ? null : host, path };
}

/** True for a well-formed script pattern (protocol §3). */
export function isScriptPattern(value: unknown): value is ScriptPattern {
  return typeof value === "string" && typeof parseScriptPattern(value) !== "string";
}

/** Valibot schema for a script pattern (protocol §3). */
export const ScriptPatternSchema = v.pipe(
  v.string(),
  v.check((value: string) => isScriptPattern(value), "Expected a script pattern"),
);

/** Where a script comes from, as matching sees it. */
export interface ScriptSource {
  /** The host of the script's URL; `null` when it is the page's own origin. */
  host: string | null;
  /** The path of the script's URL, starting with `/`, without query and fragment. */
  path: string;
}

/**
 * The source of a script from the `src` of its tag and the URL of the page (protocol §3).
 * `undefined` when the URL cannot be parsed or is not `http:` or `https:`: such a script matches
 * no pattern.
 */
export function scriptSource(src: string, pageUrl: string): ScriptSource | undefined {
  let url: URL;
  let page: URL;
  try {
    page = new URL(pageUrl);
    url = new URL(src, page);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  return { host: url.origin === page.origin ? null : url.hostname, path: url.pathname };
}

/**
 * True when a script pattern matches a script source (protocol §3). A pattern without a host
 * matches scripts of the page's own origin only; a pattern with a host never matches those.
 *
 * Throws a `TypeError` if the pattern is not well-formed.
 */
export function matchesScriptPattern(pattern: ScriptPattern, source: ScriptSource): boolean {
  const parsed = parseScriptPattern(pattern);
  if (typeof parsed === "string") throw new TypeError("Not a script pattern");
  if (parsed.host === null) {
    if (source.host !== null) return false;
  } else if (source.host === null || !matchesHostPattern(parsed.host, source.host)) {
    return false;
  }
  return parsed.path === null || matchesNamePattern(parsed.path, source.path);
}
