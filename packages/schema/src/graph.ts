/**
 * The data-path graph: the one structure the static analysis builds of an app, its lock file,
 * its structural difference and the drift rule (protocol §13).
 */
import * as v from "valibot";
import { canonicalize } from "./canonical.ts";
import type { Tier } from "./enums.ts";
import { hashCanonical, type Hash } from "./hash.ts";
import { AppSlugSchema, DeclarationIdListSchema, type DeclarationId } from "./identifiers.ts";
import { DeclarationSnapshotSchema } from "./policy-hash.ts";
import { withoutReceived } from "./problem.ts";
import { maxTier } from "./tiers.ts";
import { PROTOCOL_VERSION } from "./version.ts";
import { routeZoneIssues } from "./zones.ts";

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Valibot schema for the ID of a node: 1 to 256 printable characters, given by the analyzer. */
export const NodeIdSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(256),
  v.regex(/^[!-~](?:[ -~]*[!-~])?$/, "Expected printable ASCII"),
);

/** Where an input comes from. */
export const INPUT_SOURCES = [
  "body",
  "query",
  "params",
  "headers",
  "cookies",
  "store",
  "external",
] as const;
/** Where an output goes. */
export const OUTPUT_SINKS = ["response", "store", "host", "cookie", "storage"] as const;
/** The HTTP methods of an entry. `ALL` stands for every method. */
export const ROUTE_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "ALL",
] as const;
/** One of {@link ROUTE_METHODS}. */
export type RouteMethod = (typeof ROUTE_METHODS)[number];

const name = v.pipe(v.string(), v.minLength(1), v.maxLength(256), v.regex(/^[!-~]+$/));
const node = {
  id: NodeIdSchema,
  /** The declarations the data at this node is labelled with, sorted. */
  labels: DeclarationIdListSchema,
  /** Where the node is in the code: a file and a symbol, without line numbers. */
  at: v.exactOptional(name),
};

/**
 * Valibot schema for a node of the graph (protocol §13):
 *
 * - `input`: data enters. `source` says from where, `name` which field, `sdk` whether it is read
 *   through the SDK.
 * - `step`: data is transformed (one incoming edge) or merged (several).
 * - `output`: data leaves. `sink` says where to, `target` names the store, host, cookie or key.
 */
export const GraphNodeSchema = v.variant("kind", [
  v.strictObject({
    kind: v.literal("input"),
    ...node,
    source: v.picklist(INPUT_SOURCES),
    name: v.exactOptional(name),
    sdk: v.boolean(),
  }),
  v.strictObject({ kind: v.literal("step"), ...node }),
  v.strictObject({
    kind: v.literal("output"),
    ...node,
    sink: v.picklist(OUTPUT_SINKS),
    target: v.exactOptional(name),
  }),
]);
/** A node of the graph. */
export type GraphNode = v.InferOutput<typeof GraphNodeSchema>;

/** Valibot schema for an edge: data flows from one node to another. */
export const GraphEdgeSchema = v.strictObject({ from: NodeIdSchema, to: NodeIdSchema });
/** An edge of the graph. */
export type GraphEdge = v.InferOutput<typeof GraphEdgeSchema>;

/**
 * Valibot schema for a route path pattern (protocol §13): `/`, or segments separated by `/`. A
 * segment is literal text, `:name` for exactly one segment, or, as the last one, `*` for the rest
 * of the path, which may be empty.
 */
export const RoutePathSchema = v.pipe(
  v.string(),
  v.maxLength(1024),
  v.regex(
    /^\/$|^(?:\/(?::[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9._~!$&'()+,;=@%-]+))*(?:\/\*)?$/,
    "Expected a route path such as /api/items/:id or /assets/*",
  ),
  v.minLength(1),
);

/** The kinds of an entry a request reaches: an API endpoint or a web page. */
export const REQUEST_ENTRY_KINDS = ["api", "page"] as const;
/** The kinds of an entry no request reaches: a queue consumer or a scheduled job. */
export const HANDLER_ENTRY_KINDS = ["queue", "scheduled"] as const;

/** What every entry says of the code it runs. */
const entryNodes = {
  /** The IDs of the input nodes the entry's code reads, sorted. */
  inputs: v.array(NodeIdSchema),
  /**
   * The IDs of the steps and outputs the entry's code runs that none of its inputs leads to,
   * sorted: code tied to a declaration that takes no input, or a write of a plain value.
   */
  runs: v.array(NodeIdSchema),
};

/**
 * Valibot schema for an entry a request reaches (protocol §13): an API endpoint or a web page, by
 * method and path pattern.
 */
export const RequestEntrySchema = v.strictObject({
  kind: v.picklist(REQUEST_ENTRY_KINDS),
  method: v.picklist(ROUTE_METHODS),
  path: RoutePathSchema,
  ...entryNodes,
});
/** An entry a request reaches. */
export type RequestEntry = v.InferOutput<typeof RequestEntrySchema>;

/**
 * Valibot schema for an entry no request reaches (protocol §13): a queue consumer or a scheduled
 * job. `at` says where the handler is given to the SDK: a file and a symbol, without line
 * numbers.
 */
export const HandlerEntrySchema = v.strictObject({
  kind: v.picklist(HANDLER_ENTRY_KINDS),
  at: name,
  ...entryNodes,
});
/** An entry no request reaches. */
export type HandlerEntry = v.InferOutput<typeof HandlerEntrySchema>;

/**
 * Valibot schema for an entry of the graph (protocol §13): where the app's code starts to run,
 * with the nodes that start a data path there.
 */
export const GraphEntrySchema = v.variant("kind", [RequestEntrySchema, HandlerEntrySchema]);
/** An entry of the graph. */
export type GraphEntry = v.InferOutput<typeof GraphEntrySchema>;

/** Whether a request reaches the entry. Only such entries are in the route map. */
export function isRequestEntry(entry: GraphEntry): entry is RequestEntry {
  return entry.kind === "api" || entry.kind === "page";
}

/**
 * The key of an entry (protocol §13): `METHOD path` for a request entry, `kind at` for a queue
 * or scheduled handler. No two entries of a graph have the same key.
 */
export function entryKey(entry: GraphEntry): string {
  return isRequestEntry(entry) ? `${entry.method} ${entry.path}` : `${entry.kind} ${entry.at}`;
}

/**
 * Whether the entry starts a data path (protocol §13): it reads an input or runs a labelled step
 * or output. An entry that does neither is no data path: a route that only says "ok".
 */
export function isDataPath(entry: Pick<GraphEntry, "inputs" | "runs">): boolean {
  return entry.inputs.length > 0 || entry.runs.length > 0;
}

/** Most nodes, edges and entries of a graph. */
export const MAX_GRAPH_ELEMENTS = 100_000;

/** Valibot schema for the data-path graph of an app (protocol §13). */
export const DataGraphSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  nodes: v.pipe(v.array(GraphNodeSchema), v.maxLength(MAX_GRAPH_ELEMENTS)),
  edges: v.pipe(v.array(GraphEdgeSchema), v.maxLength(MAX_GRAPH_ELEMENTS)),
  entries: v.pipe(v.array(GraphEntrySchema), v.maxLength(MAX_GRAPH_ELEMENTS)),
});
/** The data-path graph of an app: inputs, steps, outputs, with labels. */
export type DataGraph = v.InferOutput<typeof DataGraphSchema>;

/** Request entries by path then method, then the other entries by kind then place. */
function compareEntries(a: GraphEntry, b: GraphEntry): number {
  if (isRequestEntry(a)) {
    return isRequestEntry(b) ? compare(a.path, b.path) || compare(a.method, b.method) : -1;
  }
  return isRequestEntry(b) ? 1 : compare(entryKey(a), entryKey(b));
}

function edgeKey(edge: GraphEdge): string {
  return `${edge.from} -> ${edge.to}`;
}

/**
 * The graph in canonical order (protocol §13): nodes by ID, edges by `from` then `to`, entries by
 * path then method, followed by the queue and scheduled entries by kind then place; labels and
 * the `inputs` and `runs` of an entry sorted, each ID once; equal edges once. Two graphs that
 * mean the same have the same canonical form.
 */
export function canonicalGraph(graph: DataGraph): DataGraph {
  const edges = new Map(graph.edges.map((edge) => [edgeKey(edge), edge]));
  return {
    v: graph.v,
    app: graph.app,
    nodes: graph.nodes
      .map((entry) => ({ ...entry, labels: [...new Set(entry.labels)].toSorted(compare) }))
      .toSorted((a, b) => compare(a.id, b.id)),
    edges: [...edges.values()].toSorted((a, b) => compare(a.from, b.from) || compare(a.to, b.to)),
    entries: graph.entries
      .map((entry) => ({
        ...entry,
        inputs: [...new Set(entry.inputs)].toSorted(compare),
        runs: [...new Set(entry.runs)].toSorted(compare),
      }))
      .toSorted(compareEntries),
  };
}

/** The hash of a graph: of the canonical form (RFC 8785) of its canonical order. */
export async function hashGraph(graph: DataGraph): Promise<Hash> {
  return hashCanonical(canonicalGraph(graph));
}

/** The name of the lock file in an app's repository. */
export const LOCK_FILE_NAME = "consentedge.lock.json";

/**
 * Valibot schema for the lock file (protocol §13): the graph as it was when the declarations
 * were last brought in line with it, and those declarations (canonical definition and block
 * hash, sorted by ID).
 */
export const LockSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  graph: DataGraphSchema,
  declarations: v.array(DeclarationSnapshotSchema),
});
/** The content of the lock file. */
export type Lock = v.InferOutput<typeof LockSchema>;

/**
 * Writes the lock file (protocol §13): the lock with the graph in canonical order and the
 * declarations sorted by ID, as JSON with every object's members in RFC 8785 order, indented by
 * two spaces, ending with one `LF`. The same lock always gives the same bytes.
 */
export function formatLock(lock: Lock): string {
  const canonical = {
    v: lock.v,
    graph: canonicalGraph(lock.graph),
    declarations: lock.declarations.toSorted((a, b) => compare(a.id, b.id)),
  };
  return `${JSON.stringify(JSON.parse(canonicalize(canonical)), null, 2)}\n`;
}

/** Reads a lock file. Returns the lock, or the paths and messages of what is wrong. */
export function parseLock(
  text: string,
): { ok: true; lock: Lock } | { ok: false; issues: { path: string; message: string }[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, issues: [{ path: "", message: "Not JSON" }] };
  }
  const parsed = v.safeParse(LockSchema, json);
  if (parsed.success) return { ok: true, lock: parsed.output };
  return {
    ok: false,
    issues: parsed.issues.map((issue) => ({
      path: v.getDotPath(issue) ?? "",
      message: withoutReceived(issue.message),
    })),
  };
}

/** Codes of the issues {@link validateGraph} reports. */
export const GRAPH_ISSUE_CODES = [
  /** The shape of protocol §13 is violated. */
  "schema",
  /** A node ID appears twice. */
  "duplicate_node",
  /** An edge names a node the graph does not have. */
  "unknown_node",
  /** An edge from a node to itself. */
  "self_edge",
  /** An edge leads into an input, or out of an output. */
  "wrong_direction",
  /** A node has no label: a path that is not labelled. */
  "unlabelled",
  /** A label names no declaration. */
  "unknown_label",
  /** An edge leads to a node that lacks a label of the node it comes from. */
  "label_dropped",
  /** An input is read around the SDK. */
  "input_around_sdk",
  /** An entry appears twice (same key). */
  "duplicate_entry",
  /** An entry names an input that is not an input node of the graph. */
  "unknown_input",
  /** An entry names in `runs` what is not a step or an output of the graph. */
  "unknown_run",
  /** A route can reach a declaration whose zones do not cover the route. */
  "outside_zone",
] as const;
/** One of {@link GRAPH_ISSUE_CODES}. */
export type GraphIssueCode = (typeof GRAPH_ISSUE_CODES)[number];

/** A violated rule of the graph. */
export interface GraphIssue {
  code: GraphIssueCode;
  message: string;
  /** The node concerned; for an edge, the node it leads to. */
  node?: string;
  /** For an edge: the node it comes from. */
  from?: string;
  /** The label concerned. */
  label?: DeclarationId;
  /** The entry concerned, by its key (`entryKey`). */
  entry?: string;
  /** Dotted path of the offending member, for `schema`. */
  path?: string;
}

/**
 * The declarations that can be reached from a node of the graph (protocol §13): the labels of
 * the node and of every node that can be reached from it along the edges, sorted. Returns the
 * function that answers for a node ID; an unknown ID reaches nothing.
 */
export function reachableDeclarations(
  graph: Pick<DataGraph, "nodes" | "edges">,
): (start: string) => DeclarationId[] {
  const byId = new Map(graph.nodes.map((entry) => [entry.id, entry]));
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
  return (start) => {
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
    return [...labels].toSorted(compare);
  };
}

/**
 * Checks a graph on every run (protocol §13, "Validity"): every node is labelled, every label
 * names a declaration, labels are consistent where paths continue and merge (a node carries
 * every label of the nodes that lead into it), no input is read around the SDK, and no route
 * can reach a declaration outside that declaration's zones. Also the shape and the references.
 * Returns every issue; an empty list means the graph is valid.
 *
 * `declarations` are the declarations of the policy: IDs, or objects with `id` and, for the
 * check against zones, `zones`. A declaration given without zones is active on the whole site.
 * Queue and scheduled entries are not checked against zones: no request reaches them.
 */
export function validateGraph(
  input: unknown,
  declarations: Iterable<
    DeclarationId | { id: DeclarationId; zones?: readonly string[] | undefined }
  >,
): GraphIssue[] {
  const parsed = v.safeParse(DataGraphSchema, input);
  if (!parsed.success) {
    return parsed.issues.map((issue) => ({
      code: "schema",
      path: v.getDotPath(issue) ?? "",
      message: withoutReceived(issue.message),
    }));
  }
  const graph = parsed.output;
  const given = [...declarations];
  const known = new Set(given.map((entry) => (typeof entry === "string" ? entry : entry.id)));
  const zoned = given.flatMap((entry) => (typeof entry === "string" ? [] : [entry]));
  const issues: GraphIssue[] = [];
  const byId = new Map<string, GraphNode>();
  for (const entry of graph.nodes) {
    if (byId.has(entry.id)) {
      issues.push({
        code: "duplicate_node",
        node: entry.id,
        message: `Node ${entry.id} appears twice`,
      });
      continue;
    }
    byId.set(entry.id, entry);
    if (entry.labels.length === 0) {
      issues.push({ code: "unlabelled", node: entry.id, message: `Node ${entry.id} has no label` });
    }
    for (const label of entry.labels) {
      if (!known.has(label)) {
        issues.push({
          code: "unknown_label",
          node: entry.id,
          label,
          message: `Node ${entry.id} is labelled ${label}, which is not declared`,
        });
      }
    }
    if (entry.kind === "input" && !entry.sdk) {
      issues.push({
        code: "input_around_sdk",
        node: entry.id,
        message: `Input ${entry.id} is read around the SDK`,
      });
    }
  }
  for (const edge of graph.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    const where = { from: edge.from, node: edge.to };
    if (!from || !to) {
      issues.push({ code: "unknown_node", ...where, message: "An edge names an unknown node" });
    } else if (edge.from === edge.to) {
      issues.push({ code: "self_edge", ...where, message: `Node ${edge.to} leads to itself` });
    } else if (to.kind === "input" || from.kind === "output") {
      issues.push({
        code: "wrong_direction",
        ...where,
        message: "An edge leads into an input or out of an output",
      });
    } else {
      for (const label of from.labels) {
        if (to.labels.includes(label)) continue;
        issues.push({
          code: "label_dropped",
          ...where,
          label,
          message: `The label ${label} of ${edge.from} is dropped at ${edge.to}`,
        });
      }
    }
  }
  const entries = new Set<string>();
  for (const entry of graph.entries) {
    const key = entryKey(entry);
    if (entries.has(key)) {
      issues.push({ code: "duplicate_entry", entry: key, message: `Entry ${key} appears twice` });
    }
    entries.add(key);
    for (const id of entry.inputs) {
      if (byId.get(id)?.kind === "input") continue;
      issues.push({
        code: "unknown_input",
        entry: key,
        node: id,
        message: `Entry ${key} names ${id}, which is not an input node`,
      });
    }
    for (const id of entry.runs) {
      const kind = byId.get(id)?.kind;
      if (kind === "step" || kind === "output") continue;
      issues.push({
        code: "unknown_run",
        entry: key,
        node: id,
        message: `Entry ${key} runs ${id}, which is not a step or an output`,
      });
    }
  }
  const reach = reachableDeclarations(graph);
  const routes = graph.entries.filter(isRequestEntry).map((entry) => ({
    method: entry.method,
    path: entry.path,
    declarations: [...new Set([...entry.inputs, ...entry.runs].flatMap(reach))],
  }));
  for (const issue of routeZoneIssues(routes, zoned)) {
    issues.push({
      code: "outside_zone",
      entry: `${issue.method} ${issue.path}`,
      label: issue.declaration,
      message: `Entry ${issue.method} ${issue.path} can reach ${issue.declaration} outside its zones`,
    });
  }
  return issues;
}

/** One structural difference between two graphs. */
export interface GraphDifference {
  /** What differs. */
  element: "node" | "edge" | "entry";
  /** How: it is only in the new graph, only in the old one, or in both with other content. */
  change: "added" | "removed" | "changed";
  /** The element's key: a node's ID, an edge as `from -> to`, an entry by `entryKey`. */
  key: string;
  /**
   * The IDs of the nodes the difference concerns, before and after, sorted: the node itself; both
   * ends of an edge; the `inputs` and `runs` of an entry. Empty only for an entry that is no data
   * path.
   */
  nodes: string[];
  /** The declarations the difference touches, sorted: the labels of those nodes, before and after. */
  touches: DeclarationId[];
}

/** The structural difference of two graphs. */
export interface GraphDiff {
  /** Every difference: nodes, then edges, then entries, each sorted by key. */
  differences: GraphDifference[];
}

/**
 * The structural difference between the stored graph and the current one (protocol §13). Pass
 * `null` when there is no stored graph; everything is then added.
 *
 * It is generic: nodes are compared by ID, edges by their two ends, entries by their key, and two elements with the same key differ when their canonical forms do. Nothing in it knows
 * what a difference means.
 */
export function diffGraph(before: DataGraph | null, after: DataGraph): GraphDiff {
  const old = before ? canonicalGraph(before) : { nodes: [], edges: [], entries: [] };
  const current = canonicalGraph(after);
  const labels = (graph: Pick<DataGraph, "nodes">, ids: readonly string[]): DeclarationId[] =>
    graph.nodes.filter((entry) => ids.includes(entry.id)).flatMap((entry) => entry.labels);
  const differences: GraphDifference[] = [];

  const walk = <T>(
    element: GraphDifference["element"],
    key: (item: T) => string,
    nodesOf: (item: T) => string[],
    olds: readonly T[],
    news: readonly T[],
  ): void => {
    const a = new Map(olds.map((item) => [key(item), item]));
    const b = new Map(news.map((item) => [key(item), item]));
    for (const id of [...new Set([...a.keys(), ...b.keys()])].toSorted(compare)) {
      const [x, y] = [a.get(id), b.get(id)];
      if (x !== undefined && y !== undefined && canonicalize(x) === canonicalize(y)) continue;
      const [was, is] = [x === undefined ? [] : nodesOf(x), y === undefined ? [] : nodesOf(y)];
      const touched = [...labels(old, was), ...labels(current, is)];
      differences.push({
        element,
        change: x === undefined ? "added" : y === undefined ? "removed" : "changed",
        key: id,
        nodes: [...new Set([...was, ...is])].toSorted(compare),
        touches: [...new Set(touched)].toSorted(compare),
      });
    }
  };
  walk<GraphNode>(
    "node",
    (item) => item.id,
    (item) => [item.id],
    old.nodes,
    current.nodes,
  );
  walk<GraphEdge>("edge", edgeKey, (item) => [item.from, item.to], old.edges, current.edges);
  walk<GraphEntry>(
    "entry",
    entryKey,
    (item) => [...item.inputs, ...item.runs],
    old.entries,
    current.entries,
  );
  return { differences };
}

/** Why a difference is drift. */
export const DRIFT_REASONS = [
  /** The difference touches no declaration: a path without a label. */
  "unlabelled",
  /** It touches a label that names no declaration, before or after. */
  "unknown_declaration",
  /** It touches a declaration that did not change. */
  "declaration_unchanged",
] as const;
/** One of {@link DRIFT_REASONS}. */
export type DriftReason = (typeof DRIFT_REASONS)[number];

/** A difference of the graph that no difference of the declarations matches. */
export interface Drift {
  difference: GraphDifference;
  reason: DriftReason;
  /** The declaration concerned; absent for `unlabelled`. */
  declaration?: DeclarationId;
  /** How much it weighs. */
  tier: Tier;
}

/** What {@link detectDrift} needs of the comparison of the declarations (`compareDeclarations`). */
export interface DeclarationDiff {
  declarations: readonly {
    declaration: DeclarationId;
    status: "unchanged" | "changed" | "added" | "removed";
    change: "unchanged" | Tier;
    optional: boolean;
  }[];
}

/** The result of {@link detectDrift}. */
export interface DriftResult {
  /** True when there is no drift and no revision is left to raise. */
  ok: boolean;
  /** Every unmatched difference, in the order of the differences. */
  drift: Drift[];
  /**
   * The declarations whose revision must be raised, sorted: a breaking difference touches them
   * and their own change is not breaking yet. The analyzer raises the revision.
   */
  raise: DeclarationId[];
  /** The heaviest tier among the drift; `null` without drift. */
  tier: Tier | null;
}

/**
 * Detects drift (protocol §13): every difference in the graph that is not matched by a
 * corresponding difference in the declarations. One rule, applied to every difference alike:
 *
 * 0. A difference that concerns no node is no data path and never drift: an entry that neither
 *    reads an input nor runs a step or output, before and after. A route that only says "ok" can
 *    come and go.
 * 1. Any other difference that touches no declaration is drift (`unlabelled`).
 * 2. For each declaration it touches: if neither policy has the declaration, it is drift
 *    (`unknown_declaration`); if the declaration did not change, it is drift
 *    (`declaration_unchanged`); otherwise the difference is matched.
 * 3. What a difference weighs follows from what it touches: a removal is `editorial`; anything
 *    else is `breaking` where it touches an optional declaration, an unknown one or none, and
 *    `additive` where it touches a required one.
 * 4. A matched difference that weighs `breaking` needs the declaration's change to be breaking
 *    too. Where a declaration that both policies have changed less than that, it is listed in
 *    `raise`.
 */
export function detectDrift(graphDiff: GraphDiff, declarationDiff: DeclarationDiff): DriftResult {
  const changes = new Map(
    declarationDiff.declarations.map((change) => [change.declaration, change]),
  );
  const drift: Drift[] = [];
  const raise = new Set<DeclarationId>();
  for (const difference of graphDiff.differences) {
    if (difference.nodes.length === 0) continue;
    const removal = difference.change === "removed";
    if (difference.touches.length === 0) {
      drift.push({ difference, reason: "unlabelled", tier: removal ? "editorial" : "breaking" });
      continue;
    }
    for (const declaration of difference.touches) {
      const change = changes.get(declaration);
      const tier: Tier = removal
        ? "editorial"
        : change === undefined || change.optional
          ? "breaking"
          : "additive";
      if (change === undefined) {
        drift.push({ difference, reason: "unknown_declaration", declaration, tier });
      } else if (change.status === "unchanged") {
        drift.push({ difference, reason: "declaration_unchanged", declaration, tier });
      } else if (
        tier === "breaking" &&
        change.status === "changed" &&
        change.change !== "breaking"
      ) {
        raise.add(declaration);
      }
    }
  }
  return {
    ok: drift.length === 0 && raise.size === 0,
    drift,
    raise: [...raise].toSorted(compare),
    tier: drift.length === 0 ? null : maxTier(drift.map((entry) => entry.tier)),
  };
}
