/**
 * The route map: every endpoint and page of an app with the declarations it can reach
 * (protocol §13, "Route map").
 */
import * as v from "valibot";
import {
  canonicalGraph,
  hashGraph,
  INPUT_SOURCES,
  isRequestEntry,
  NodeIdSchema,
  REQUEST_ENTRY_KINDS,
  ROUTE_METHODS,
  RoutePathSchema,
  type DataGraph,
} from "./graph.ts";
import { HashSchema } from "./hash.ts";
import { AppSlugSchema, DeclarationIdListSchema, type DeclarationId } from "./identifiers.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Media type of a served route map. */
export const ROUTE_MAP_CONTENT_TYPE = "application/json";

/** Valibot schema for one route of the map. */
export const MappedRouteSchema = v.strictObject({
  /** `api`: refused with a problem. `page`: interrupted with the consent page. */
  kind: v.picklist(REQUEST_ENTRY_KINDS),
  method: v.picklist(ROUTE_METHODS),
  path: RoutePathSchema,
  /** The route's inputs, sorted by ID, each with the declarations its data can reach. */
  inputs: v.array(
    v.strictObject({
      id: NodeIdSchema,
      source: v.picklist(INPUT_SOURCES),
      name: v.exactOptional(v.string()),
      declarations: DeclarationIdListSchema,
    }),
  ),
  /**
   * Every declaration the route can reach, sorted: the union over its inputs and over the steps
   * and outputs its code runs without an input.
   */
  declarations: DeclarationIdListSchema,
});
/** One route of the map. */
export type MappedRoute = v.InferOutput<typeof MappedRouteSchema>;

/**
 * Valibot schema for the route map (protocol §13): the projection of the graph the middleware
 * needs. The app serves it next to its `PRIVACY.md`.
 */
export const RouteMapSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  /** The hash of the graph the map was made from (`hashGraph`). */
  graph: HashSchema,
  /** The routes, sorted by path, then method. */
  routes: v.array(MappedRouteSchema),
});
/** The route map of an app. */
export type RouteMap = v.InferOutput<typeof RouteMapSchema>;

/**
 * Projects the graph onto its routes (protocol §13): the entries a request reaches. Queue and
 * scheduled entries are left out; a route that is no data path stays, with no declaration.
 *
 * For every route and each of its inputs: the declarations the input's data can reach are the
 * labels of the input and of every node that can be reached from it along the edges. The route's
 * declarations are those of its inputs and what can be reached the same way from the nodes it
 * `runs`.
 */
export async function routeMap(graph: DataGraph): Promise<RouteMap> {
  const canonical = canonicalGraph(graph);
  const byId = new Map(canonical.nodes.map((node) => [node.id, node]));
  const next = new Map<string, string[]>();
  for (const edge of canonical.edges)
    next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);

  const reach = (start: string): DeclarationId[] => {
    const seen = new Set<string>([start]);
    const queue = [start];
    const labels = new Set<DeclarationId>();
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      for (const label of byId.get(id)?.labels ?? []) labels.add(label);
      for (const to of next.get(id) ?? []) {
        if (!seen.has(to)) {
          seen.add(to);
          queue.push(to);
        }
      }
    }
    return [...labels].toSorted();
  };

  const routes = canonical.entries.filter(isRequestEntry).map((entry) => {
    const inputs = entry.inputs.flatMap((id) => {
      const node = byId.get(id);
      if (node?.kind !== "input") return [];
      return [
        {
          id,
          source: node.source,
          ...(node.name === undefined ? {} : { name: node.name }),
          declarations: reach(id),
        },
      ];
    });
    return {
      kind: entry.kind,
      method: entry.method,
      path: entry.path,
      inputs,
      declarations: [
        ...new Set([
          ...inputs.flatMap((input) => input.declarations),
          ...entry.runs.flatMap(reach),
        ]),
      ].toSorted(),
    };
  });
  return { v: PROTOCOL_VERSION, app: canonical.app, graph: await hashGraph(graph), routes };
}

function segments(path: string): string[] {
  const clean = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  return clean === "/" ? [] : clean.slice(1).split("/");
}

/** Per segment: 2 for literal text, 1 for a parameter, 0 for the wildcard. `undefined`: no match. */
function score(pattern: string, path: string[]): number[] | undefined {
  const parts = segments(pattern);
  const scores: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (part === "*" && index === parts.length - 1) return [...scores, 0];
    const segment = path[index];
    if (segment === undefined) return undefined;
    if (part.startsWith(":")) scores.push(1);
    else if (part === segment) scores.push(2);
    else return undefined;
  }
  return parts.length === path.length ? scores : undefined;
}

/**
 * Finds the route of a request (protocol §13) and the declarations it can reach.
 *
 * - The path is taken up to `?` or `#` and is not decoded. One final `/` is ignored, except for
 *   the root.
 * - A pattern matches when every segment matches: literal text the equal segment, `:name` any
 *   one segment, a final `*` the rest of the path, also when nothing is left.
 * - The method is compared in upper case. An entry with the method `ALL` matches every method. A
 *   `HEAD` request matches `GET` entries.
 * - Among the matching routes the most specific wins: segment by segment, literal text before a
 *   parameter before the wildcard; then the exact method before `GET` for `HEAD` before `ALL`;
 *   then the lower pattern in code-unit order.
 *
 * Returns `undefined` when no route matches: the map does not know the request.
 */
export function declarationsForRequest(
  map: Pick<RouteMap, "routes">,
  method: string,
  path: string,
): { route: MappedRoute; declarations: DeclarationId[] } | undefined {
  const wanted = method.toUpperCase();
  const cut = path.search(/[?#]/);
  const parts = segments(cut === -1 ? path : path.slice(0, cut));
  let best: { route: MappedRoute; scores: number[]; method: number } | undefined;
  for (const route of map.routes) {
    const methodScore =
      route.method === wanted
        ? 2
        : wanted === "HEAD" && route.method === "GET"
          ? 1
          : route.method === "ALL"
            ? 0
            : -1;
    if (methodScore < 0) continue;
    const scores = score(route.path, parts);
    if (!scores) continue;
    if (best) {
      let order = 0;
      for (
        let index = 0;
        order === 0 && index < Math.max(scores.length, best.scores.length);
        index++
      ) {
        order = (scores[index] ?? -1) - (best.scores[index] ?? -1);
      }
      order ||= methodScore - best.method;
      order ||= route.path < best.route.path ? 1 : -1;
      if (order <= 0) continue;
    }
    best = { route, scores, method: methodScore };
  }
  return best ? { route: best.route, declarations: [...best.route.declarations] } : undefined;
}
