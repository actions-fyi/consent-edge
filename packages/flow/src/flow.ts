/**
 * The full framework: sources, processors and sinks for one manifest, and the facade a handler
 * receives instead of `env`.
 */
import type { SubjectId } from "@consentedge/schema";
import type { Labelled } from "./labelled.ts";
import type { ManifestShape, StoreItemPurposes, StorePurposes } from "./manifest-types.ts";
import { checkedProcessor, execute, type LooseSpec } from "./processor.ts";
import type { CommonPurposes, Inputs, Processor, ProcessorSpec } from "./processor-types.ts";
import { Reader, SourceDefinitions, type FlowConfig } from "./reader.ts";
import { memoiseEntitled, type Runtime, type RuntimeOptions } from "./runtime.ts";
import type { Column, Columns, D1Store, KvStore, QueueStore } from "./stores.ts";
import { d1Insert } from "./write/d1.ts";
import { kvPut, queueSend } from "./write/envelopes.ts";
import { respond } from "./write/response.ts";

/** What a D1 write accepts: per column, a value that permits every purpose the column names. */
export type Insert<M extends ManifestShape, S extends string, C extends Columns> = {
  readonly [K in keyof C]: C[K] extends Column<infer T, infer I>
    ? Labelled<T, StoreItemPurposes<M, S, I>>
    : never;
};

/** The facade a handler receives instead of `env`: read, run processors, write. */
export class Flow<M extends ManifestShape> extends Reader<M> {
  readonly #runtime: Runtime;

  constructor(runtime: Runtime) {
    super(runtime);
    this.#runtime = runtime;
  }

  /**
   * Runs a processor. Every input must be usable for the processor's purpose: the compiler
   * checks it, and the labels are checked again at runtime. Resolves to `undefined` when the
   * run was skipped because a subject is not entitled; the skip is recorded.
   *
   * The output may be used for the purposes all inputs had in common.
   */
  run<In, Pur extends string, Out, const A extends Inputs<In, Pur>>(
    processor: Processor<In, Pur, Out>,
    inputs: A,
  ): Promise<Labelled<Awaited<Out>, CommonPurposes<A>> | undefined> {
    return execute(this.#runtime, processor as never, inputs as never) as Promise<
      Labelled<Awaited<Out>, CommonPurposes<A>> | undefined
    >;
  }

  /** Inserts or replaces the row of a D1 store whose subject key is `key`, from labelled values. */
  insert<S extends string, C extends Columns>(
    store: D1Store<S, C>,
    key: string | number,
    row: Insert<M, S, C>,
  ): Promise<void> {
    return d1Insert(this.#runtime, store, key, row);
  }

  /** Writes a labelled value to a KV store; its label goes into the entry's metadata. */
  kvPut<S extends string, T>(
    store: KvStore<S, T>,
    key: string,
    value: Labelled<T, StorePurposes<M, S>>,
  ): Promise<void> {
    return kvPut(this.#runtime, store, key, value);
  }

  /** Sends a labelled value to a queue as an envelope. */
  send<S extends string, T>(
    store: QueueStore<S, T>,
    value: Labelled<T, StorePurposes<M, S>>,
  ): Promise<void> {
    return queueSend(this.#runtime, store, value);
  }

  /**
   * A JSON response carrying a labelled value. Refused unless the value is public or is the
   * requesting subject's own data.
   */
  respond(
    value: Labelled<unknown, never>,
    to: { readonly subject: SubjectId; readonly status?: number },
  ): Response {
    return respond(value, to.subject, to.status);
  }
}

/** A definition with processors and sinks. */
export class FlowDefinition<M extends ManifestShape> extends SourceDefinitions<M> {
  /**
   * Defines a processor. The definition is checked against the manifest by the compiler and
   * again when the module loads.
   */
  processor<
    const Id extends string,
    Pur extends M["purposes"][number]["id"],
    In,
    Out,
    Sink extends string = never,
  >(spec: ProcessorSpec<M, Id, Pur, In, Out, Sink>): Processor<In, Pur, Out> {
    return checkedProcessor(this.index, spec as unknown as LooseSpec) as unknown as Processor<
      In,
      Pur,
      Out
    >;
  }

  /** The facade for one request or queue batch. `env` goes in here and nowhere else. */
  open(env: object, options: RuntimeOptions): Flow<M> {
    return new Flow<M>(
      this.runtime(env, {
        entitled: memoiseEntitled(options.entitled),
        ...(options.record ? { record: options.record } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }),
    );
  }
}

/**
 * Starts a flow definition from a manifest constant. Purposes, data items, recipients and stores
 * are read from the manifest's literal types.
 *
 * @example
 * const app = defineFlow(manifest, { recipients: { mailer: ["api.mailer.example"] } });
 * const users = app.d1("d1:users", { binding: "DB", table: "users", columns: { ... } });
 * const send = app.processor({ id: "newsletter.send", purpose: "example/newsletter", ... });
 * // in a handler:
 * const flow = app.open(env, { entitled });
 * const row = await flow.get(users, id);
 * if (row) await flow.run(send, { email: row.email });
 */
export function defineFlow<const M extends ManifestShape>(
  manifest: M,
  config: FlowConfig<M>,
): FlowDefinition<M> {
  return new FlowDefinition(manifest, config);
}
