/**
 * The entries of an app (protocol §13): every route of its routers by method and path pattern,
 * with the inputs its handlers read. Also the queue and scheduled handlers, which the graph has
 * no entry for.
 */
import { RoutePathSchema, ROUTE_METHODS, type GraphEntry } from "@consentedge/schema";
import type ts from "typescript";
import * as v from "valibot";
import type { AnalyzerProblem, Effects, Interpreter } from "./interpreter.ts";
import { relativeFile } from "./names.ts";
import { EMPTY, value, type RawKind, type Route, type Router, type Value } from "./value.ts";

/** An entry with its inputs as handles of the builder. */
export type PendingEntry = Omit<GraphEntry, "inputs"> & { inputs: Set<string> };

/** A handler that no request reaches: a queue consumer or a scheduled job. */
export interface PendingBackground {
  kind: "queue" | "scheduled";
  site: ts.Node;
  inputs: Set<string>;
}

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

/** Whether a middleware registered for `pattern` runs for the route `path`. */
export function middlewareCovers(pattern: string, path: string): boolean {
  if (pattern === "/*" || pattern === path) return true;
  if (!pattern.endsWith("/*")) return false;
  const base = pattern.slice(0, -2);
  return path === base || path.startsWith(`${base}/`);
}

interface Flat {
  route: Route;
  path: string;
}

function flatten(router: Router, prefix: string, seen: ReadonlySet<Router>): Flat[] {
  if (seen.has(router)) return [];
  const here = prefix + router.base;
  const inside = new Set([...seen, router]);
  return [
    ...router.routes.map((route) => ({
      route,
      path: joinPath(here, route.path === "*" ? "/*" : route.path),
    })),
    ...router.mounts.flatMap((mount) => flatten(mount.router, here + mount.prefix, inside)),
  ];
}

function merge(into: Effects, from: Effects): void {
  for (const input of from.inputs) into.inputs.add(input);
  into.page ||= from.page;
}

/**
 * Follows every handler of the app and returns its entries. Call it after
 * `interpreter.runModules()`.
 */
export function findEntries(
  interpreter: Interpreter,
  root: string,
): { entries: PendingEntry[]; background: PendingBackground[]; problems: AnalyzerProblem[] } {
  const problems: AnalyzerProblem[] = [];
  const background: PendingBackground[] = [];
  const always: Effects = { inputs: new Set(), page: false };
  let fetches = 0;
  for (const wrapped of interpreter.wrapped) {
    if (wrapped.fetch) {
      fetches++;
      merge(always, interpreter.run(wrapped.fetch, [raw("request"), raw("env"), EMPTY]));
    }
    if (wrapped.queue) {
      const found = interpreter.run(wrapped.queue, [raw("batch"), raw("env"), EMPTY]);
      background.push({ kind: "queue", site: wrapped.site, inputs: found.inputs });
    }
    if (wrapped.scheduled) {
      const found = interpreter.run(wrapped.scheduled, [EMPTY, raw("env"), EMPTY]);
      background.push({ kind: "scheduled", site: wrapped.site, inputs: found.inputs });
    }
  }

  const mounted = new Set(
    interpreter.routers.flatMap((router) => router.mounts.map((mount) => mount.router)),
  );
  const entries = new Map<string, PendingEntry>();
  const methods: readonly string[] = ROUTE_METHODS;
  for (const router of interpreter.routers) {
    if (mounted.has(router)) continue;
    const flat = flatten(router, "", new Set());
    const follow = (route: Route): Effects => {
      const found: Effects = { inputs: new Set(), page: false };
      for (const handler of route.handlers) {
        merge(found, interpreter.run(handler, [raw("context"), NEXT]));
      }
      return found;
    };
    const middleware = flat
      .filter((entry) => entry.route.middleware)
      .map((entry) => ({ path: entry.path, effects: follow(entry.route) }));
    for (const { route, path } of flat) {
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
      const found = follow(route);
      merge(found, always);
      for (const entry of middleware) {
        if (middlewareCovers(entry.path, path)) merge(found, entry.effects);
      }
      for (const method of route.methods) {
        for (const pattern of patterns) {
          const key = `${method} ${pattern}`;
          const entry = entries.get(key) ?? {
            kind: "api",
            method: method as GraphEntry["method"],
            path: pattern,
            inputs: new Set<string>(),
          };
          for (const input of found.inputs) entry.inputs.add(input);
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
    });
  }
  return { entries: [...entries.values()], background, problems };
}
