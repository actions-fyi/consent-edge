/**
 * The read-only part of the framework: declarations of sources, and a facade that reads them.
 * It restores and labels data; it cannot run processors or write anywhere but the log. Small
 * enough to be used alone (the `@consentedge/flow/read` entry point).
 */
import type { SubjectId } from "@consentedge/schema";
import type * as v from "valibot";
import { FlowError } from "./errors.ts";
import { DEFAULT_COHORT_THRESHOLD } from "./label.ts";
import type { Labelled } from "./labelled.ts";
import { log, type LogValue } from "./log.ts";
import { indexManifest, type ManifestIndex } from "./manifest-index.ts";
import type { ManifestShape, RecipientIn, StoreOf, StorePurposes } from "./manifest-types.ts";
import { readBody } from "./read/body.ts";
import { d1All, d1Get } from "./read/d1.ts";
import { kvGet, queueReceive } from "./read/envelopes.ts";
import { fetchFrom } from "./read/external.ts";
import type { Runtime } from "./runtime.ts";
import {
  mustBeIdentifier,
  type Body,
  type BodySource,
  type Column,
  type Columns,
  type D1Store,
  type ExternalSource,
  type Fields,
  type KvStore,
  type QueueStore,
  type Row,
} from "./stores.ts";

/** Settings of a flow definition that are not in the manifest. */
export type FlowConfig<M extends ManifestShape> = {
  /** Subjects above which a label collapses into a cohort. Default 100. */
  readonly cohortThreshold?: number;
} & ([RecipientIn<M>] extends [never]
  ? { readonly recipients?: Readonly<Record<string, never>> }
  : {
      /** The hosts each recipient of the manifest may be reached at. */
      readonly recipients: { readonly [R in RecipientIn<M>]: readonly string[] };
    });

/** The declarations every definition offers: the sources of manifest `M`. */
export class SourceDefinitions<M extends ManifestShape> {
  /** The manifest the definition was made from. */
  readonly manifest: M;
  /** The manifest, indexed. */
  readonly index: ManifestIndex;
  /** The definition's settings. */
  readonly config: FlowConfig<M>;

  constructor(manifest: M, config: FlowConfig<M>) {
    this.manifest = manifest;
    this.index = indexManifest(manifest);
    this.config = config;
  }

  /** Declares a D1 table as store `id`. Every tagged column names an item the store holds. */
  d1<
    S extends M["stores"][number]["id"],
    const C extends Columns<keyof StoreOf<M, S>["items"] & string>,
  >(
    id: S,
    table: {
      readonly binding: string;
      readonly table: string;
      readonly columns: C;
      readonly subject?: (key: string | number) => SubjectId;
    },
  ): D1Store<S, C> {
    mustBeIdentifier(table.table, `${id}: the table name`);
    const subjectKey = this.index.subjectKey(id);
    if (subjectKey !== undefined) mustBeIdentifier(subjectKey, `${id}: the subject key`);
    for (const [name, column] of Object.entries<Column<unknown, string>>(table.columns)) {
      mustBeIdentifier(name, `${id}: column ${name}`);
      this.index.storeItem(id, column.item);
    }
    if (subjectKey !== undefined && table.subject === undefined) {
      throw new FlowError("definition_invalid", `${id} has a subject key but no subject function`);
    }
    const subject =
      table.subject ??
      ((): never => {
        throw new FlowError("definition_invalid", `${id} has no subject key`);
      });
    return {
      kind: "d1",
      id,
      binding: table.binding,
      table: table.table,
      columns: table.columns,
      subject,
    };
  }

  /** Declares a KV namespace as store `id`. */
  kv<S extends M["stores"][number]["id"], T>(
    id: S,
    namespace: Omit<KvStore<S, T>, "kind" | "id">,
  ): KvStore<S, T> {
    this.index.storeAll(id);
    return { kind: "kv", id, ...namespace };
  }

  /** Declares a queue as store `id`. */
  queue<S extends M["stores"][number]["id"], T>(
    id: S,
    queue: Omit<QueueStore<S, T>, "kind" | "id">,
  ): QueueStore<S, T> {
    this.index.storeAll(id);
    return { kind: "queue", id, ...queue };
  }

  /** Declares a route's request body as a source. Every field names an item some purpose collects. */
  input<const F extends Fields>(id: string, fields: F): BodySource<F> {
    for (const declared of Object.values(fields)) this.index.collectedItem(declared.item);
    return { kind: "body", id, fields };
  }

  /** Declares an external HTTP source as store `id`. */
  external<S extends M["stores"][number]["id"], T>(
    id: S,
    source: { readonly hosts: readonly string[]; readonly schema: v.GenericSchema<unknown, T> },
  ): ExternalSource<S, T> {
    this.index.storeAll(id);
    return { kind: "external", id, ...source };
  }

  /** Framework-internal: the runtime state for one request. */
  protected runtime(env: object, options: Partial<Runtime> = {}): Runtime {
    return {
      env,
      index: this.index,
      recipients: (this.config.recipients ?? {}) as Runtime["recipients"],
      cohortThreshold: this.config.cohortThreshold ?? DEFAULT_COHORT_THRESHOLD,
      entitled: () => Promise.resolve(false),
      record: () => undefined,
      fetch: (input, init) => fetch(input, init),
      ...options,
    };
  }
}

/** The read-only facade a handler receives instead of `env`. */
export class Reader<M extends ManifestShape> {
  readonly #runtime: Runtime;

  constructor(runtime: Runtime) {
    this.#runtime = runtime;
  }

  /** The row of a D1 store whose subject key is `key`, each column labelled. */
  get<S extends string, C extends Columns>(
    store: D1Store<S, C>,
    key: string | number,
  ): Promise<Row<M, S, C> | undefined> {
    return d1Get(this.#runtime, store, key) as Promise<Row<M, S, C> | undefined>;
  }

  /** Up to `limit` rows of a D1 store, each column labelled. */
  all<S extends string, C extends Columns>(
    store: D1Store<S, C>,
    limit: number,
  ): Promise<Row<M, S, C>[]> {
    return d1All(this.#runtime, store, limit) as Promise<Row<M, S, C>[]>;
  }

  /** The labelled value of a KV entry, restored from its metadata. */
  kvGet<S extends string, T>(
    store: KvStore<S, T>,
    key: string,
  ): Promise<Labelled<T, StorePurposes<M, S>> | undefined> {
    return kvGet(this.#runtime, store, key) as Promise<
      Labelled<T, StorePurposes<M, S>> | undefined
    >;
  }

  /** The labelled value of a queue message, restored from its envelope. */
  receive<S extends string, T>(
    store: QueueStore<S, T>,
    body: unknown,
  ): Labelled<T, StorePurposes<M, S>> {
    return queueReceive(this.#runtime, store, body) as Labelled<T, StorePurposes<M, S>>;
  }

  /** The declared fields of a request body, labelled as data of `about.subject`. */
  body<F extends Fields>(
    source: BodySource<F>,
    request: Request,
    about: { readonly subject: SubjectId },
  ): Promise<Body<M, F>> {
    return readBody(this.#runtime, source, request, about.subject) as Promise<Body<M, F>>;
  }

  /** JSON fetched from a declared external source, labelled as data of `about.subjects`. */
  fetchFrom<S extends string, T>(
    source: ExternalSource<S, T>,
    url: string,
    about: { readonly subjects: readonly SubjectId[] } = { subjects: [] },
  ): Promise<Labelled<T, StorePurposes<M, S>>> {
    return fetchFrom(this.#runtime, source, url, about.subjects) as Promise<
      Labelled<T, StorePurposes<M, S>>
    >;
  }

  /** Writes a log line. Labelled values print as `[labelled]`. */
  log(event: string, fields?: Readonly<Record<string, LogValue>>): void {
    log(event, fields);
  }
}

/** A definition that can only read. */
export class ReaderDefinition<M extends ManifestShape> extends SourceDefinitions<M> {
  /** The read-only facade for one request. `env` goes in here and nowhere else. */
  open(env: object, options: { readonly fetch?: typeof fetch } = {}): Reader<M> {
    return new Reader<M>(this.runtime(env, options.fetch ? { fetch: options.fetch } : {}));
  }
}

/**
 * Starts a read-only definition from a manifest constant.
 *
 * @example
 * const source = defineReader(manifest, { recipients: {} });
 * const jobs = source.queue("queue:jobs", { binding: "JOBS", schema: JobSchema });
 * const job = source.open(env).receive(jobs, message.body);
 */
export function defineReader<const M extends ManifestShape>(
  manifest: M,
  config: FlowConfig<M>,
): ReaderDefinition<M> {
  return new ReaderDefinition(manifest, config);
}
