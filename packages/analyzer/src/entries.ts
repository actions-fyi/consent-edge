/**
 * The entries of an app (protocol §13): every route of its routers by method and path pattern,
 * and its queue and scheduled handlers, each with the nodes its code makes.
 */
import { RoutePathSchema, ROUTE_METHODS, type RouteMethod } from "@consentedge/schema";
import * as v from "valibot";
import type { PendingEntry, PendingHandlerEntry, PendingRequestEntry } from "./builder.ts";
import {
  MAINTENANCE_OPTIONS,
  mergeEffects,
  noEffects,
  REQUEST_OPTIONS,
  type AnalyzerProblem,
  type Effects,
  type Interpreter,
} from "./interpreter.ts";
import { placeOf, relativeFile } from "./names.ts";
import { EMPTY, value, type RawKind, type Route, type Router, type Value } from "./value.ts";

const raw = (kind: RawKind): Value => value({ raw: new Set([kind]) });
const NEXT = value({ benign: true });

/** Joins the parts of a route path the way a router does: one `/` between them, none at the end. */
export function joinPath(...parts: string[]): string {
  const joined = parts
    .filter((part) => part !== "")
    .map((part) => (part.startsWith("/") ? part : `/${part}`))
    .join("")
    // Runs of slashes become one: "/api//users" gives "/api/users".
    .replace(/\/{2,}/g, "/");
  if (joined === "") return "/";
  return joined.length > 1 && joined.endsWith("/") ? joined.slice(0, -1) : joined;
}

/**
 * A router's path as protocol route patterns, or `undefined` when the protocol has no pattern
 * for it. `:id{[0-9]+}` loses its expression; a final optional `:id?` gives two patterns.
 */
export function routePatterns(path: string): string[] | undefined {
  const segments = path === "/" ? [] : path.slice(1).split("/");
  const fixed: string[] = [];
  let optional = false;
  for (const [index, segment] of segments.entries()) {
    // A parameter with an expression in braces: ":id{[0-9]+}" gives ":id"; "{id}" is left alone.
    let part = segment.replace(/^(:[A-Za-z_][A-Za-z0-9_]*)\{.*\}(\??)$/, "$1$2");
    if (part.startsWith(":") && part.endsWith("?")) {
      if (index !== segments.length - 1) return undefined;
      optional = true;
      part = part.slice(0, -1);
    }
    fixed.push(part);
  }
  const whole = fixed.length === 0 ? "/" : `/${fixed.join("/")}`;
  const patterns = optional ? [`/${fixed.slice(0, -1).join("/")}`, whole] : [whole];
  return patterns.every((pattern) => v.is(RoutePathSchema, pattern)) ? patterns : undefined;
}

/** The segments of a router path: `:` for a parameter of any name, `*` for a wildcard. */
function patternSegments(path: string): string[] {
  const clean = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (clean === "/" || clean === "") return [];
  return clean
    .slice(1)
    .split("/")
    .map((segment) => (segment.startsWith(":") ? ":" : segment));
}

/**
 * Whether two router paths can match the same request path: compared by what the patterns mean,
 * segment by segment. A parameter matches any one segment, whatever its name; a final `*`
 * matches the rest of the path, also when nothing is left; literal text matches itself.
 */
export function patternsOverlap(a: string, b: string): boolean {
  const left = patternSegments(a);
  const right = patternSegments(b);
  for (let index = 0; ; index++) {
    const one = left[index];
    const other = right[index];
    if (one === "*" && index === left.length - 1) return true;
    if (other === "*" && index === right.length - 1) return true;
    if (one === undefined || other === undefined) return one === other;
    if (one !== ":" && other !== ":" && one !== other) return false;
  }
}

/**
 * Whether a middleware registered for `pattern` can run for a request the route `path` answers.
 * That is the case when the two patterns overlap, not only when the middleware's pattern
 * contains the route's: a catch-all route answers requests under `/api/` too, and a middleware
 * for `/api/*` runs for those.
 */
export function middlewareCovers(pattern: string, path: string): boolean {
  return patternsOverlap(pattern, path);
}

interface Flat {
  route: Route;
  path: string;
  /** The error handlers that take what the route's handlers throw. */
  errors: readonly Value[];
}

function flatten(
  router: Router,
  prefix: string,
  seen: ReadonlySet<Router>,
  inherited: readonly Value[] = [],
): Flat[] {
  if (seen.has(router)) return [];
  const here = prefix + router.base;
  const inside = new Set([...seen, router]);
  // A mounted router without an error handler of its own has the one of the router around it.
  const errors = router.errors.length > 0 ? router.errors : inherited;
  return [
    ...router.routes.map((route) => ({
      route,
      path: joinPath(here, route.path === "*" ? "/*" : route.path),
      errors,
    })),
    ...router.mounts.flatMap((mount) => flatten(mount.router, here + mount.prefix, inside, errors)),
  ];
}

/**
 * Follows every handler of the app and returns its entries. Call it after
 * `interpreter.runModules()`.
 */
export function findEntries(
  interpreter: Interpreter,
  root: string,
): { entries: PendingEntry[]; problems: AnalyzerProblem[] } {
  const problems: AnalyzerProblem[] = [];
  const handlers = new Map<string, PendingHandlerEntry>();
  /** Several handlers given at the same place are one entry. */
  const addHandler = (kind: PendingHandlerEntry["kind"], at: string, found: Effects): void => {
    const key = `${kind} ${at}`;
    const entry = handlers.get(key) ?? { kind, at, inputs: new Set(), nodes: new Set() };
    for (const input of found.inputs) entry.inputs.add(input);
    for (const node of found.nodes) entry.nodes.add(node);
    handlers.set(key, entry);
  };
  const always = noEffects();
  let fetches = 0;
  for (const wrapped of interpreter.wrapped) {
    // What the app gives the SDK to call is code of the app. The SDK calls the session callback
    // on every request, and the others while it answers one: they count for every route.
    for (const name of REQUEST_OPTIONS) {
      const option = wrapped.options.get(name);
      if (!option) continue;
      const args = name === "session" ? [raw("request"), raw("env")] : [];
      mergeEffects(
        always,
        interpreter.run(
          option,
          args,
          EMPTY,
          name === "onError" ? {} : { identity: wrapped.identity },
        ),
      );
    }
    for (const name of MAINTENANCE_OPTIONS) {
      const option = wrapped.options.get(name);
      // The SDK's maintenance calls these, on the scheduled event.
      if (option) addHandler("scheduled", placeOf(root, wrapped.site), interpreter.run(option, []));
    }
    if (wrapped.fetch) {
      fetches++;
      mergeEffects(always, interpreter.run(wrapped.fetch, [raw("request"), raw("env"), EMPTY]));
    }
    if (wrapped.queue) {
      const found = interpreter.run(wrapped.queue, [raw("batch"), raw("env"), EMPTY]);
      addHandler("queue", placeOf(root, wrapped.site), found);
    }
    if (wrapped.scheduled) {
      const found = interpreter.run(wrapped.scheduled, [EMPTY, raw("env"), EMPTY]);
      addHandler("scheduled", placeOf(root, wrapped.site), found);
    }
  }

  const mounted = new Set(
    interpreter.routers.flatMap((router) => router.mounts.map((mount) => mount.router)),
  );
  const entries = new Map<string, PendingRequestEntry>();
  const methods: readonly string[] = ROUTE_METHODS;
  for (const router of interpreter.routers) {
    if (mounted.has(router)) continue;
    const flat = flatten(router, "", new Set());
    const follow = ({ route, errors }: Flat): Effects => {
      const found = noEffects();
      for (const handler of route.handlers) {
        mergeEffects(found, interpreter.run(handler, [raw("context"), NEXT], EMPTY, { errors }));
      }
      return found;
    };
    const middleware = flat
      .filter((entry) => entry.route.middleware)
      .map((entry) => ({ path: entry.path, effects: follow(entry) }));
    for (const flatRoute of flat) {
      const { route, path } = flatRoute;
      if (route.middleware) continue;
      const patterns = routePatterns(path);
      const unknown = route.methods.find((method) => !methods.includes(method));
      if (!patterns || unknown !== undefined) {
        const file = route.site.getSourceFile();
        const position = file.getLineAndCharacterOfPosition(route.site.getStart());
        problems.push({
          code: "unsupported_route",
          file: relativeFile(root, file),
          line: position.line + 1,
          column: position.character + 1,
          message: patterns
            ? `The method ${unknown} is not one a route map can hold`
            : `The path ${path} cannot be written as a route pattern`,
        });
        continue;
      }
      if (route.handlers.every((handler) => handler.fns.length === 0 && !handler.external)) {
        const file = route.site.getSourceFile();
        const position = file.getLineAndCharacterOfPosition(route.site.getStart());
        problems.push({
          code: "route_without_handler",
          file: relativeFile(root, file),
          line: position.line + 1,
          column: position.character + 1,
          message: `The handler of ${path} is no function the analysis can follow, so what the route does is not in the graph`,
        });
      }
      const found = follow(flatRoute);
      mergeEffects(found, always);
      for (const entry of middleware) {
        if (middlewareCovers(entry.path, path)) mergeEffects(found, entry.effects);
      }
      for (const method of route.methods) {
        for (const pattern of patterns) {
          const key = `${method} ${pattern}`;
          const entry: PendingRequestEntry = entries.get(key) ?? {
            kind: "api",
            method: method as RouteMethod,
            path: pattern,
            inputs: new Set(),
            nodes: new Set(),
          };
          for (const input of found.inputs) entry.inputs.add(input);
          for (const node of found.nodes) entry.nodes.add(node);
          if (found.page) entry.kind = "page";
          entries.set(key, entry);
        }
      }
    }
  }

  // An app without a router answers everything in its fetch handler.
  if (entries.size === 0 && fetches > 0) {
    entries.set("ALL /*", {
      kind: always.page ? "page" : "api",
      method: "ALL",
      path: "/*",
      inputs: always.inputs,
      nodes: always.nodes,
    });
  }
  return { entries: [...entries.values(), ...handlers.values()], problems };
}
