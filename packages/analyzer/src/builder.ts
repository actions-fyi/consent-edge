/**
 * Collects the nodes and edges the analysis finds and makes the graph of them (protocol §13).
 */
import {
  canonicalGraph,
  PROTOCOL_VERSION,
  type DataGraph,
  type GraphEntry,
  type GraphNode,
  type HandlerEntry,
  type RequestEntry,
} from "@consentedge/schema";
import type ts from "typescript";
import { placeOf, printable, relativeFile } from "./names.ts";
import type { InputSource } from "./sdk-api.ts";

/** Where a node is in the source, for messages. Not part of the graph. */
export interface NodeLocation {
  /** Path relative to the project root, with forward slashes. */
  file: string;
  /** Counted from 1. */
  line: number;
  /** Counted from 1. */
  column: number;
  /** Why the node has no label of its own, when the analysis could not give it one. */
  note?: string;
}

type Sink = Extract<GraphNode, { kind: "output" }>["sink"];

/** What the analysis says of a node when it finds it. */
export type NodeSpec = {
  /** Distinguishes the node from others at the same place, e.g. `body:account`. */
  key: string;
  /** The declarations the node is labelled with by itself. */
  labels: readonly (string | undefined)[];
  /**
   * The analysis could not label the node: it keeps no label, also not those that lead into it,
   * so that it is reported.
   */
  opaque?: string | undefined;
} & (
  | { kind: "input"; source: InputSource; name?: string | undefined; sdk: boolean }
  | { kind: "step" }
  | { kind: "output"; sink: Sink; target?: string | undefined }
);

/** What the analysis found of an entry: the handles of its inputs and of every node its code makes. */
interface Found {
  inputs: Set<string>;
  nodes: Set<string>;
}
/** A request entry before the graph is made. */
export type PendingRequestEntry = Omit<RequestEntry, "inputs" | "runs"> & Found;
/** A queue or scheduled entry before the graph is made. */
export type PendingHandlerEntry = Omit<HandlerEntry, "inputs" | "runs"> & Found;
/** An entry before the graph is made. */
export type PendingEntry = PendingRequestEntry | PendingHandlerEntry;

interface Pending {
  spec: NodeSpec;
  base: string;
  at: string;
  site: ts.Node;
  labels: Set<string>;
  opaque: string | undefined;
}

const MAX_ID = 256;

/** Builds the graph. Node handles are internal until {@link GraphBuilder.finish}. */
export class GraphBuilder {
  readonly #root: string;
  readonly #nodes = new Map<string, Pending>();
  readonly #edges = new Map<string, { from: string; to: string }>();

  constructor(root: string) {
    this.#root = root;
  }

  /**
   * Adds the node found at `site`, or finds it again: the same site and key are the same node,
   * however often the analysis passes. Returns its handle.
   */
  node(site: ts.Node, spec: NodeSpec): string {
    const at = placeOf(this.#root, site);
    const base = `${at}:${printable(spec.key)}`;
    const handle = `${base}\u0000${site.getSourceFile().fileName}\u0000${site.getStart()}`;
    let pending = this.#nodes.get(handle);
    if (!pending) {
      pending = { spec, base, at, site, labels: new Set(), opaque: spec.opaque };
      this.#nodes.set(handle, pending);
    }
    for (const label of spec.labels) {
      if (label === undefined) pending.opaque ??= "The declaration ID is not a string literal";
      else pending.labels.add(label);
    }
    return handle;
  }

  /**
   * Says that the analysis loses the data at a node: it keeps no label from then on, so that it
   * is reported.
   */
  lose(handle: string, note: string): void {
    const pending = this.#nodes.get(handle);
    if (pending) pending.opaque ??= note;
  }

  /**
   * The nodes that data reaches which their own declaration does not cover: a declaration's
   * code, store or host that takes data labelled with a declaration it does not depend on.
   * `reach` gives a declaration and everything it depends on.
   */
  outsideReach(
    reach: (declaration: string) => readonly string[],
  ): { site: ts.Node; own: string[]; label: string }[] {
    const labels = this.#labels();
    const found: { site: ts.Node; own: string[]; label: string }[] = [];
    for (const [handle, pending] of this.#nodes) {
      if (pending.spec.kind === "input" || pending.opaque !== undefined) continue;
      if (pending.labels.size === 0) continue;
      const allowed = new Set(pending.labels);
      for (const own of pending.labels) for (const label of reach(own)) allowed.add(label);
      for (const label of [...(labels.get(handle) ?? [])].toSorted()) {
        if (!allowed.has(label)) {
          found.push({ site: pending.site, own: [...pending.labels].toSorted(), label });
        }
      }
    }
    return found;
  }

  /** Adds edges from every node of `from` to `to`. */
  edges(from: Iterable<string>, to: string): void {
    for (const source of from) {
      if (source === to) continue;
      const pending = this.#nodes.get(source);
      // Nothing flows out of an output, and nothing into an input.
      if (!pending || pending.spec.kind === "output") continue;
      if (this.#nodes.get(to)?.spec.kind === "input") continue;
      this.#edges.set(`${source}\u0001${to}`, { from: source, to });
    }
  }

  /** The final ID of every handle: the place and key, numbered where several sites share them. */
  #ids(): Map<string, string> {
    const groups = new Map<string, [string, Pending][]>();
    for (const entry of this.#nodes) {
      const group = groups.get(entry[1].base) ?? [];
      group.push(entry);
      groups.set(entry[1].base, group);
    }
    const ids = new Map<string, string>();
    for (const [base, group] of groups) {
      group.sort(
        ([, a], [, b]) =>
          a.site.getSourceFile().fileName.localeCompare(b.site.getSourceFile().fileName) ||
          a.site.getStart() - b.site.getStart(),
      );
      for (const [index, [handle]] of group.entries()) {
        const id = index === 0 ? base : `${base}#${index + 1}`;
        ids.set(handle, id.length <= MAX_ID ? id : shorten(id));
      }
    }
    return ids;
  }

  /** The labels of every node: its own and those of every node that leads into it. */
  #labels(): Map<string, Set<string>> {
    const labels = new Map<string, Set<string>>();
    for (const [handle, pending] of this.#nodes) {
      labels.set(handle, new Set(pending.opaque === undefined ? pending.labels : []));
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const edge of this.#edges.values()) {
        const to = labels.get(edge.to);
        if (!to || this.#nodes.get(edge.to)?.opaque !== undefined) continue;
        for (const label of labels.get(edge.from) ?? []) {
          if (!to.has(label)) {
            to.add(label);
            changed = true;
          }
        }
      }
    }
    return labels;
  }

  /**
   * What an entry runs (protocol §13): the steps and outputs its code makes that none of its
   * inputs leads to.
   */
  #runs(entry: Found): string[] {
    const next = new Map<string, string[]>();
    for (const edge of this.#edges.values()) {
      next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
    }
    const reached = new Set(entry.inputs);
    const queue = [...entry.inputs];
    for (let handle = queue.pop(); handle !== undefined; handle = queue.pop()) {
      for (const to of next.get(handle) ?? []) {
        if (reached.has(to)) continue;
        reached.add(to);
        queue.push(to);
      }
    }
    return [...entry.nodes].filter(
      (handle) => !reached.has(handle) && this.#nodes.get(handle)?.spec.kind !== "input",
    );
  }

  /**
   * Makes the graph, in canonical order. `entries` name their nodes by handle. Also returns
   * where every node is, and a function from handles to IDs.
   */
  finish(
    app: string,
    entries: readonly PendingEntry[],
  ): { graph: DataGraph; locations: Record<string, NodeLocation>; id: (handle: string) => string } {
    const ids = this.#ids();
    const labels = this.#labels();
    const id = (handle: string): string => ids.get(handle) ?? handle;
    const locations: Record<string, NodeLocation> = {};
    const nodes: GraphNode[] = [];
    for (const [handle, pending] of this.#nodes) {
      const { spec, site } = pending;
      const file = site.getSourceFile();
      const position = file.getLineAndCharacterOfPosition(site.getStart());
      locations[id(handle)] = {
        file: relativeFile(this.#root, file),
        line: position.line + 1,
        column: position.character + 1,
        ...(pending.opaque === undefined ? {} : { note: pending.opaque }),
      };
      const common = {
        id: id(handle),
        labels: [...(labels.get(handle) ?? [])].toSorted(),
        at: pending.at,
      };
      if (spec.kind === "input") {
        const name = spec.name === undefined ? undefined : printable(spec.name).slice(0, MAX_ID);
        nodes.push({
          kind: "input",
          ...common,
          source: spec.source,
          ...(name ? { name } : {}),
          sdk: spec.sdk,
        });
      } else if (spec.kind === "output") {
        const target =
          spec.target === undefined ? undefined : printable(spec.target).slice(0, MAX_ID);
        nodes.push({ kind: "output", ...common, sink: spec.sink, ...(target ? { target } : {}) });
      } else {
        nodes.push({ kind: "step", ...common });
      }
    }
    const graph = canonicalGraph({
      v: PROTOCOL_VERSION,
      app,
      nodes,
      edges: [...this.#edges.values()].map((edge) => ({ from: id(edge.from), to: id(edge.to) })),
      entries: entries.map(({ nodes: _nodes, ...entry }): GraphEntry => ({
        ...entry,
        inputs: [...entry.inputs].map(id),
        runs: this.#runs({ inputs: entry.inputs, nodes: _nodes }).map(id),
      })),
    });
    return { graph, locations, id };
  }
}

/** Keeps an ID within the limit: its start, and a number made of the rest. */
function shorten(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index++) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(index)) >>> 0;
  }
  return `${id.slice(0, MAX_ID - 10)}~${hash.toString(16).padStart(8, "0")}`;
}
