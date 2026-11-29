/**
 * Declarations of the places data comes from and goes to: D1 tables, KV namespaces, queues,
 * request bodies and external sources. Each is checked against the manifest's `stores`, and each
 * says which binding it wraps. Declarations are plain data; reading and writing is done by the
 * facade.
 */
import type { SubjectId } from "@consentedge/schema";
import type * as v from "valibot";
import { FlowError } from "./errors.ts";
import type { Labelled } from "./labelled.ts";
import type {
  CollectingPurposes,
  ManifestShape,
  StoreItemPurposes,
  StoreItems,
} from "./manifest-types.ts";

/** A column's schema tag: the data item it holds. `T` is the column's TypeScript type. */
export interface Column<T, I extends string> {
  /** The data item, e.g. `contact.email`. */
  readonly item: I;
  /** Type-only. */
  readonly type?: T;
}

/** A TEXT column holding data item `item`. */
export function text<const I extends string>(item: I): Column<string, I> {
  return { item };
}

/** An INTEGER or REAL column holding data item `item`. */
export function numeric<const I extends string>(item: I): Column<number, I> {
  return { item };
}

/** The columns of a table, by column name. */
export type Columns<I extends string = string> = Readonly<Record<string, Column<unknown, I>>>;

/** A D1 table, declared as a store. */
export interface D1Store<S extends string, C extends Columns> {
  readonly kind: "d1";
  /** The store's ID in the manifest. */
  readonly id: S;
  /** The name of the D1 binding. */
  readonly binding: string;
  /** The table. */
  readonly table: string;
  /** The tagged columns. Untagged columns are never read. */
  readonly columns: C;
  /** The subject a row is about, from the value of the store's subject key. */
  readonly subject: (key: string | number) => SubjectId;
}

/** One row read from store `S`: every column labelled with the purposes the manifest names. */
export type Row<M extends ManifestShape, S extends string, C extends Columns> = {
  readonly [K in keyof C]: C[K] extends Column<infer T, infer I>
    ? Labelled<T, StoreItemPurposes<M, S, I>>
    : never;
};

/** A KV namespace or a queue, declared as a store holding one data item. */
export interface EnvelopeStore<K extends "kv" | "queue", S extends string, T> {
  readonly kind: K;
  /** The store's ID in the manifest. */
  readonly id: S;
  /** The name of the binding. */
  readonly binding: string;
  /** Validates the data on the way in. */
  readonly schema: v.GenericSchema<unknown, T>;
  /**
   * The declared default for data that arrives without an envelope: who it is about. It is then
   * labelled with everything the manifest says about the store. Without this, bare data is
   * rejected.
   */
  unlabelled?(data: T): readonly SubjectId[];
}

/** A KV namespace declared as a store. The label is kept in each entry's metadata. */
export type KvStore<S extends string, T> = EnvelopeStore<"kv", S, T>;
/** A queue declared as a store. Messages are envelopes. */
export type QueueStore<S extends string, T> = EnvelopeStore<"queue", S, T>;

/** One declared input of a route: the data item a body field carries, and its validation. */
export interface Field<T, I extends string> {
  /** The data item. */
  readonly item: I;
  /** Validates the field. */
  readonly schema: v.GenericSchema<unknown, T>;
}

/** A body field carrying data item `item`. */
export function field<const I extends string, T>(
  item: I,
  schema: v.GenericSchema<unknown, T>,
): Field<T, I> {
  return { item, schema };
}

/** The declared inputs of a route, by field name. */
export type Fields<I extends string = string> = Readonly<Record<string, Field<unknown, I>>>;

/** A route's request body, declared as a source. */
export interface BodySource<F extends Fields> {
  readonly kind: "body";
  /** The source's ID, e.g. `request:signup`. Appears in labels. */
  readonly id: string;
  /** The declared fields. Anything else in the body is dropped. */
  readonly fields: F;
}

/** A parsed body: every declared field labelled with the purposes that collect its item. */
export type Body<M extends ManifestShape, F extends Fields> = {
  readonly [K in keyof F]: F[K] extends Field<infer T, infer I>
    ? Labelled<T, CollectingPurposes<M, I>>
    : never;
};

/** An external HTTP source, declared as a store holding one data item. */
export interface ExternalSource<S extends string, T> {
  readonly kind: "external";
  /** The store's ID in the manifest. */
  readonly id: S;
  /** The hosts the source may be fetched from. */
  readonly hosts: readonly string[];
  /** Validates the response body (JSON). */
  readonly schema: v.GenericSchema<unknown, T>;
}

/** The items a store's columns may be tagged with. */
export type TaggableItems<M extends ManifestShape, S extends string> = StoreItems<M, S>;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Throws unless `name` can be written into SQL as an identifier without quoting. */
export function mustBeIdentifier(name: string, what: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new FlowError("definition_invalid", `${what} is not a plain SQL identifier`);
  }
}
