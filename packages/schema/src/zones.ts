/**
 * Zones: the paths of the site on which a declaration is active (protocol §3, "Zones"; §8).
 */
import * as v from "valibot";
import type { DeclarationId } from "./identifiers.ts";
import { matchesNamePattern, namePatternProblem, type NamePattern } from "./patterns.ts";
import { normalizeRequestPath } from "./request-path.ts";

/** A zone pattern, e.g. `/portal/*` or `/checkout`. */
export type ZonePattern = string;

/**
 * The characters of a zone pattern: those of a normalised path, and `*`. It accepts
 * "/portal/*" and rejects "/a b" (a space) and "/a,b" (a comma).
 */
const ZONE_CHARACTERS = /^[A-Za-z0-9._~!$&'()+;=@%/*-]+$/;

/**
 * Says why a string is not a zone pattern, or `null` if it is one (protocol §3). A zone pattern
 * is a name pattern for the path of a request:
 *
 * - it starts with `/` and is a well-formed name pattern (1 to 128 characters, `*` the wildcard);
 * - its characters are those a normalised path has: letters, digits,
 *   `. _ ~ ! $ & ' ( ) + ; = @ - %`, `/` and `*`. A path is matched in its normalised spelling
 *   (`normalizeRequestPath`), so any other character is written as its percent escape.
 */
export function zonePatternProblem(value: string): string | null {
  const problem = namePatternProblem(value);
  if (problem !== null) return problem;
  if (!value.startsWith("/")) return "A zone pattern starts with /";
  if (!ZONE_CHARACTERS.test(value)) {
    return "A zone pattern consists of the characters of a normalised path and *";
  }
  return null;
}

/** True for a well-formed zone pattern (protocol §3). */
export function isZonePattern(value: unknown): value is ZonePattern {
  return typeof value === "string" && zonePatternProblem(value) === null;
}

/** Valibot schema for a zone pattern (protocol §3). */
export const ZonePatternSchema = v.pipe(
  v.string(),
  v.check((value: string) => isZonePattern(value), "Expected a zone pattern such as /portal/*"),
);

/** The end of a zone pattern that also covers the path before it. */
const REST_SUFFIX = "/*";

/**
 * The name patterns a zone pattern stands for (protocol §3): itself, and, when it ends with
 * `/*`, also the pattern without that end. So `/portal/*` covers `/portal` and everything below
 * it, as a route pattern with a final `*` does.
 */
function globsOf(pattern: ZonePattern): NamePattern[] {
  const base = pattern.endsWith(REST_SUFFIX) ? pattern.slice(0, -REST_SUFFIX.length) : "";
  return base === "" ? [pattern] : [pattern, base];
}

/**
 * The path of a request as zones see it (protocol §3): normalised (`normalizeRequestPath`), and
 * without one final `/`, except for the root. `undefined` for a path that does not normalise.
 */
export function zonePath(path: string): string | undefined {
  const normal = normalizeRequestPath(path);
  if (normal === undefined) return undefined;
  return normal.length > 1 && normal.endsWith("/") ? normal.slice(0, -1) : normal;
}

/**
 * True when a zone pattern matches the path of a request (protocol §3). The path is taken as
 * {@link zonePath} gives it. The whole path must match; `*` matches any sequence of characters,
 * `/` included. A pattern that ends with `/*` also matches the path before that end. A path that
 * does not normalise matches nothing.
 *
 * Throws a `TypeError` if the pattern is not well-formed.
 */
export function matchesZonePattern(pattern: ZonePattern, path: string): boolean {
  if (!isZonePattern(pattern)) throw new TypeError("Not a zone pattern");
  const normal = zonePath(path);
  if (normal === undefined) return false;
  return globsOf(pattern).some((glob) => matchesNamePattern(glob, normal));
}

/** What the zone functions need to know of a declaration. Absent zones mean none. */
export interface ZonedDeclaration {
  id: DeclarationId;
  zones?: readonly ZonePattern[] | undefined;
}

/** True when a declaration names zones. Without zones it is active on the whole site. */
export function isZoned(declaration: Pick<ZonedDeclaration, "zones">): boolean {
  return (declaration.zones?.length ?? 0) > 0;
}

/**
 * True when a declaration is active on a path (protocol §8, "Zones"): it names no zones, or one
 * of its zones matches the path. Without a path (`undefined`) every declaration is active: the
 * question is then about the site as a whole, as in the privacy portal.
 */
export function isActiveAt(
  declaration: Pick<ZonedDeclaration, "zones">,
  path: string | undefined,
): boolean {
  if (path === undefined || !isZoned(declaration)) return true;
  return (declaration.zones ?? []).some((zone) => matchesZonePattern(zone, path));
}

/** The declarations that are active on a path ({@link isActiveAt}), in the order given. */
export function activeDeclarations<D extends Pick<ZonedDeclaration, "zones">>(
  declarations: readonly D[],
  path: string | undefined,
): D[] {
  return declarations.filter((declaration) => isActiveAt(declaration, path));
}

const SEGMENT = 0;
const ANY = 1;
/** One character, any run of characters without `/`, or any run of characters. */
type Token = string | typeof SEGMENT | typeof ANY;

/** Most pairs of states the inclusion check visits before it gives up and says no. */
const MAX_INCLUSION_STATES = 50_000;

/**
 * True when every path the tokens can spell is matched by one of the name patterns. Both sides
 * are regular, so this is decided exactly: the patterns are run together over every word of the
 * left side, by the classes of characters that can tell them apart.
 */
function covered(tokens: readonly Token[], globs: readonly NamePattern[]): boolean {
  const alphabet = new Set<string>(["/"]);
  for (const token of tokens) if (typeof token === "string") alphabet.add(token);
  for (const glob of globs) for (const char of glob) if (char !== "*") alphabet.add(char);
  // The empty string stands for every character that is in no pattern. It is not `/`.
  const symbols = [...alphabet, ""];

  const offsets: number[] = [];
  let total = 0;
  for (const glob of globs) {
    offsets.push(total);
    total += glob.length + 1;
  }
  const charAt = (state: number): string | undefined => {
    for (let index = globs.length - 1; index >= 0; index--) {
      const offset = offsets[index] as number;
      if (state >= offset) return (globs[index] as string)[state - offset];
    }
    return undefined;
  };
  const close = (states: Iterable<number>): number[] => {
    const set = new Set<number>();
    for (let state of states) {
      set.add(state);
      while (charAt(state) === "*") set.add(++state);
    }
    return [...set].toSorted((a, b) => a - b);
  };
  const step = (states: readonly number[], symbol: string): number[] =>
    close(
      states.flatMap((state) => {
        const char = charAt(state);
        if (char === "*") return [state];
        return char !== undefined && char === symbol ? [state + 1] : [];
      }),
    );
  const accepts = (states: readonly number[]): boolean =>
    states.some((state) => charAt(state) === undefined);

  const seen = new Set<string>();
  const queue: [position: number, states: number[]][] = [[0, close(offsets)]];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const [position, states] = next;
    const key = `${position}:${states.join(",")}`;
    if (seen.has(key)) continue;
    if (seen.size >= MAX_INCLUSION_STATES) return false;
    seen.add(key);
    const token = tokens[position];
    if (token === undefined) {
      if (!accepts(states)) return false;
      continue;
    }
    if (typeof token === "string") {
      queue.push([position + 1, step(states, token)]);
      continue;
    }
    queue.push([position + 1, states]);
    for (const symbol of symbols) {
      if (token === SEGMENT && symbol === "/") continue;
      queue.push([position, step(states, symbol)]);
    }
  }
  return true;
}

/** The paths a route pattern matches, as token lists: one, or two for a final `*`. */
function routeTokens(route: string): Token[][] {
  const clean = route.length > 1 && route.endsWith("/") ? route.slice(0, -1) : route;
  const parts = clean === "/" ? [] : clean.slice(1).split("/");
  const rest = parts.at(-1) === "*";
  const tokens: Token[] = [];
  for (const part of rest ? parts.slice(0, -1) : parts) {
    tokens.push("/");
    if (part.startsWith(":")) tokens.push(SEGMENT);
    else tokens.push(...part);
  }
  const exact: Token[] = tokens.length === 0 ? ["/"] : tokens;
  return rest ? [exact, [...tokens, "/", ANY]] : [exact];
}

function zoneTokens(zone: ZonePattern): Token[][] {
  return globsOf(zone).map((glob) => [...glob].map((char) => (char === "*" ? ANY : char)));
}

function zoneGlobs(zones: readonly ZonePattern[]): NamePattern[] {
  for (const zone of zones) if (!isZonePattern(zone)) throw new TypeError("Not a zone pattern");
  return zones.flatMap(globsOf);
}

/**
 * True when a route lies inside zones (protocol §13, "Zones"): every path the route pattern
 * matches is matched by one of the zone patterns. The route pattern is the one of the graph and
 * the route map: literal segments, `:name` for one segment, a final `*` for the rest. The check
 * is exact, not a comparison of prefixes: `/portal/:id` lies inside `/portal/*`, and `/portal/*`
 * does not lie inside `/portal/a*`. No zones means the whole site: every route lies inside.
 *
 * Throws a `TypeError` if a zone pattern is not well-formed.
 */
export function routeWithinZones(route: string, zones: readonly ZonePattern[]): boolean {
  if (zones.length === 0) return true;
  const globs = zoneGlobs(zones);
  return routeTokens(route).every((tokens) => covered(tokens, globs));
}

/**
 * True when zones lie inside other zones (protocol §3, rule `dependency_zone`): every path a
 * pattern of `inner` matches is matched by a pattern of `outer`. No zones means the whole site,
 * so everything lies inside an empty `outer`, and an empty `inner` only inside an empty `outer`.
 *
 * Throws a `TypeError` if a zone pattern is not well-formed.
 */
export function zonesWithin(inner: readonly ZonePattern[], outer: readonly ZonePattern[]): boolean {
  if (outer.length === 0) return true;
  if (inner.length === 0) return false;
  const globs = zoneGlobs(outer);
  zoneGlobs(inner);
  return inner.every((zone) => zoneTokens(zone).every((tokens) => covered(tokens, globs)));
}

/** A route that can reach a declaration outside the declaration's zones. */
export interface RouteZoneIssue {
  method: string;
  /** The route pattern. */
  path: string;
  /** The declaration whose zones do not cover the route. */
  declaration: DeclarationId;
}

/**
 * Checks routes against the zones of the declarations they can reach (protocol §13, "Zones"):
 * code of a zoned declaration may run only on routes inside its zones. Returns one issue per
 * route and declaration, sorted by path, method and declaration; an empty list means every route
 * fits. A declaration the list does not have is not judged here.
 *
 * `routes` are the routes of a route map, or anything of that shape.
 */
export function routeZoneIssues(
  routes: readonly { method: string; path: string; declarations: readonly DeclarationId[] }[],
  declarations: readonly ZonedDeclaration[],
): RouteZoneIssue[] {
  const zoned = new Map(
    declarations.filter(isZoned).map((declaration) => [declaration.id, declaration.zones ?? []]),
  );
  const issues: RouteZoneIssue[] = [];
  for (const route of routes) {
    for (const id of new Set(route.declarations)) {
      const zones = zoned.get(id);
      if (zones && !routeWithinZones(route.path, zones)) {
        issues.push({ method: route.method, path: route.path, declaration: id });
      }
    }
  }
  const key = (issue: RouteZoneIssue): string =>
    `${issue.path}\n${issue.method}\n${issue.declaration}`;
  return issues.toSorted((a, b) => Number(key(a) > key(b)) - Number(key(a) < key(b)));
}
