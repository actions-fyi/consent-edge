/**
 * The abstract value of an expression: what the analysis knows a value may carry or be.
 */
import type ts from "typescript";
import type { StoreKind } from "./sdk-api.ts";

/**
 * What a value read around the SDK is: the raw request, the Worker's `env`, a router's context,
 * its request wrapper, a URL made from the request, or a batch of queue messages.
 */
export type RawKind = "request" | "env" | "context" | "router-request" | "url" | "batch";

/** A declaration marker on a function: `declaration("<id>")`. */
export interface Marker {
  /** The declaration ID; `undefined` when it is not a string literal. */
  id: string | undefined;
}

/** A function the analysis can follow. */
export interface FnRef {
  node: ts.FunctionLikeDeclaration;
  /** Set when the function is declaration code. */
  marker?: Marker;
  /** `"wrapper"`: plain parameters, opened by the SDK. `"decorator"`: labelled parameters. */
  form?: "wrapper" | "decorator";
}

/** A store definition: `table`, `kv`, `r2` or `queue` with literal arguments. */
export interface StoreDef {
  kind: StoreKind;
  /** The store's name at run time, e.g. `d1:DB.users`. */
  target: string;
  /** For `kv`, `r2` and `queue`: the declaration; `undefined` when it is not a literal. */
  declaration?: string | undefined;
  /** For `table`: the declaration of each column; `undefined` when it is not a literal. */
  columns?: ReadonlyMap<string, string | undefined>;
  /** False when the definition could not be read completely. */
  complete: boolean;
}

/** One registered route or middleware of a router. */
export interface Route {
  /** Protocol methods, e.g. `["GET"]`; empty for a middleware. */
  methods: string[];
  /** The path as the router takes it. */
  path: string;
  middleware: boolean;
  handlers: Value[];
  site: ts.Node;
}

/** A router: its routes, the routers mounted in it and its error handlers. */
export interface Router {
  id: number;
  base: string;
  routes: Route[];
  mounts: { prefix: string; router: Router }[];
  /**
   * The handlers given to the router's `onError`: what a handler of the router throws goes to
   * them. A mounted router without one of its own has the one of the router it is mounted in.
   */
  errors: Value[];
}

/** What the analysis knows of a value. Immutable: combine with {@link union}. */
export interface Value {
  /** The graph nodes whose data the value may carry. */
  readonly nodes: ReadonlySet<string>;
  readonly raw: ReadonlySet<RawKind>;
  readonly fns: readonly FnRef[];
  readonly stores: readonly StoreDef[];
  readonly routers: readonly Router[];
  /**
   * The declaration markers the value may be: `declaration("<id>")` before it is applied. A
   * marker is a value like any other, so it is followed through variables and members, and
   * applying it to a function gives that function as declaration code.
   */
  readonly markers: readonly Marker[];
  /** The members of an object literal. */
  readonly props?: ReadonlyMap<string, Value>;
  /**
   * The objects the value may be, each named by the place that makes it: an object or list
   * literal, a `new` expression, a class for its instances. What is written into an object
   * later (`holder.v = x`, `list.push(x)`) is kept per object by the interpreter, so that it is
   * found through every variable that holds the object.
   */
  readonly objs: readonly ts.Node[];
  /** Comes from outside the project: a library or a global. Calls of it are not followed. */
  readonly external: boolean;
  /** A callable that is known to carry no data, such as a router's `next`. */
  readonly benign: boolean;
}

/** The value that carries nothing. */
export const EMPTY: Value = {
  nodes: new Set(),
  raw: new Set(),
  fns: [],
  stores: [],
  routers: [],
  markers: [],
  objs: [],
  external: false,
  benign: false,
};

/** A value with the given members and nothing else. */
export function value(parts: Partial<Value>): Value {
  return { ...EMPTY, ...parts };
}

/** A value that carries the data of graph nodes. */
export function ofNodes(...ids: string[]): Value {
  return value({ nodes: new Set(ids) });
}

function distinct<T>(items: readonly T[], key: (item: T) => unknown): T[] {
  const seen = new Set<unknown>();
  return items.filter((item) => {
    const id = key(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** The value that may be any of the given ones. */
export function union(...values: readonly Value[]): Value {
  const parts = values.filter((entry) => entry !== EMPTY);
  if (parts.length === 0) return EMPTY;
  if (parts.length === 1 && parts[0]) return parts[0];
  let props: Map<string, Value> | undefined;
  for (const part of parts) {
    for (const [name, member] of part.props ?? []) {
      props ??= new Map();
      props.set(name, union(props.get(name) ?? EMPTY, member));
    }
  }
  return {
    nodes: new Set(parts.flatMap((part) => [...part.nodes])),
    raw: new Set(parts.flatMap((part) => [...part.raw])),
    fns: distinct(
      parts.flatMap((part) => part.fns),
      (fn) =>
        `${fn.node.pos}:${fn.node.getSourceFile().fileName}:${fn.marker?.id ?? ""}:${fn.form ?? ""}`,
    ),
    stores: distinct(
      parts.flatMap((part) => part.stores),
      (store) => store,
    ),
    routers: distinct(
      parts.flatMap((part) => part.routers),
      (router) => router,
    ),
    markers: distinct(
      parts.flatMap((part) => part.markers),
      (marker) => marker.id,
    ),
    ...(props ? { props } : {}),
    objs: distinct(
      parts.flatMap((part) => part.objs),
      (obj) => obj,
    ),
    external: parts.some((part) => part.external),
    benign: parts.some((part) => part.benign),
  };
}

/** A stable text for a value, to tell two calls with the same arguments apart from others. */
export function fingerprint(input: Value): string {
  if (input === EMPTY) return "";
  const props = [...(input.props ?? [])]
    .map(([name, member]) => `${name}=${fingerprint(member)}`)
    .toSorted();
  return [
    [...input.nodes].toSorted().join(","),
    [...input.raw].toSorted().join(","),
    input.fns
      .map((fn) => `${fn.node.getSourceFile().fileName}@${fn.node.pos}/${fn.marker?.id ?? ""}`)
      .join(","),
    input.stores.map((store) => store.target).join(","),
    input.routers.map((router) => router.id).join(","),
    input.markers.map((marker) => marker.id ?? "?").join(","),
    props.join(","),
    input.objs.map((obj) => `${obj.getSourceFile().fileName}@${obj.pos}`).join(","),
    input.external ? "x" : "",
    input.benign ? "b" : "",
  ].join("|");
}
