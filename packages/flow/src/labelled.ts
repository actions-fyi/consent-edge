/**
 * Labelled values.
 *
 * `seal` and `reveal` are the framework's only way in and out of a labelled value. They are
 * exported from this module for the sources, sinks and the processor runner, and are NOT
 * re-exported from the package entry points.
 */
import type { Label } from "./label.ts";

declare const permits: unique symbol;

/** What a labelled value turns into wherever it is printed or serialised. */
export const REDACTED = "[labelled]";

const sealKey: unique symbol = Symbol("seal");

let read: (labelled: Labelled<unknown, never>) => unknown;

/**
 * A value with its label. The raw value sits in a JavaScript private field: it cannot be read,
 * logged, spread, cloned or serialised from outside this module. This holds at runtime, not only
 * in types.
 *
 * `P` is the union of purposes the value may be used for. It is contravariant: a value usable
 * for `"a" | "b"` can stand in where one usable for `"a"` is asked for, never the reverse.
 */
export class Labelled<out T, in P extends string> {
  readonly #value: T;
  /** The value's label. Plain data; safe to read and to log. */
  readonly label: Label;
  /** Type-only: makes `P` contravariant. Does not exist at runtime. */
  declare readonly [permits]: (purpose: P) => void;

  static {
    read = (labelled) => labelled.#value;
  }

  /** Not callable from outside the framework: values are labelled by sources and processors. */
  constructor(key: typeof sealKey, value: T, label: Label) {
    if (key !== sealKey) throw new TypeError("Labelled values are created by sources");
    this.#value = value;
    this.label = label;
    Object.freeze(this);
  }

  /** Always `"[labelled]"`: `JSON.stringify` never sees the value. */
  toJSON(): string {
    return REDACTED;
  }

  /** Always `"[labelled]"`: string concatenation and templates never see the value. */
  toString(): string {
    return REDACTED;
  }
}

/** Any labelled value, whatever it holds and permits. */
export type AnyLabelled = Labelled<unknown, never>;

/** The purposes `L` may be used for. */
export type PurposesOf<L> = L extends Labelled<unknown, infer P> ? P : never;

/** The type of the value inside `L`. */
export type ValueOf<L> = L extends Labelled<infer T, never> ? T : never;

/** Framework-internal: labels a raw value. The label's purposes must be the runtime form of `P`. */
export function seal<T, P extends string>(value: T, label: Label): Labelled<T, P> {
  return new Labelled<T, P>(sealKey, value, label);
}

/** Framework-internal: the raw value. */
export function reveal<T>(labelled: Labelled<T, never>): T {
  return read(labelled) as T;
}

/** True for a labelled value made by this copy of the framework. */
export function isLabelled(value: unknown): value is AnyLabelled {
  return value instanceof Labelled;
}
