/**
 * Labelled values: data with the declarations it belongs to (protocol §13, `labels`).
 *
 * `seal` and `reveal` are the only way in and out of a labelled value. They are used by the
 * SDK's inputs, outputs and declaration code and are not exported from the package.
 */

const sealKey: unique symbol = Symbol("consentedge.seal");

let read: (labelled: Labelled<unknown, string>) => unknown;

/**
 * A value with its labels. The raw value sits in a JavaScript private field: it cannot be read,
 * logged, spread, cloned or serialised from outside the SDK. This holds at run time, not only in
 * the types.
 *
 * `D` is the union of the declarations the value is labelled with. A value may stand in where
 * more labels are expected, never where fewer are: a label cannot be dropped by assignment.
 */
export class Labelled<out T, out D extends string = string> {
  readonly #value: T;
  /** The declarations the value is labelled with, sorted. Plain data; safe to read and to log. */
  readonly labels: readonly D[];

  static {
    read = (labelled) => labelled.#value;
  }

  /** Not callable from outside the SDK: values are labelled by inputs and declaration code. */
  constructor(key: symbol, value: T, labels: readonly D[]) {
    if (key !== sealKey) throw new TypeError("Labelled values are created by the SDK's inputs");
    this.#value = value;
    this.labels = Object.freeze([...new Set(labels)].toSorted());
    Object.freeze(this);
  }

  /** `"[labelled a,b]"`: `JSON.stringify` never sees the value. */
  toJSON(): string {
    return this.toString();
  }

  /** `"[labelled a,b]"`: string concatenation and templates never see the value. */
  toString(): string {
    return `[labelled ${this.labels.join(",")}]`;
  }
}

/** The labels of a labelled value; `never` for anything else. */
export type LabelsOf<V> = V extends Labelled<unknown, infer D> ? D : never;

/** The type inside a labelled value; the type itself for anything else. */
export type ValueOf<V> = V extends Labelled<infer T, string> ? T : V;

/** SDK-internal: labels a raw value. */
export function seal<T, D extends string>(value: T, labels: readonly D[]): Labelled<T, D> {
  return new Labelled<T, D>(sealKey, value, labels);
}

/** SDK-internal: the raw value. The caller has checked that the labels allow it. */
export function reveal<T>(labelled: Labelled<T, string>): T {
  return read(labelled) as T;
}

/** True for a labelled value. */
export function isLabelled(value: unknown): value is Labelled<unknown, string> {
  return value instanceof Labelled;
}

/**
 * Combines values into one labelled value: a list into a list, an object into an object with
 * the same keys. The result carries the labels of every part (the labels join). Parts that are
 * not labelled are taken as they are.
 *
 * ```ts
 * const both = combine({ user, edition }); // Labelled<{ user: User; edition: Edition }, "account" | "newsletter">
 * const rows = combine(await users.select(["email"], {})); // Labelled<Row[], "account">
 * ```
 */
export function combine<const V extends readonly unknown[] | Readonly<Record<string, unknown>>>(
  parts: V,
): Labelled<{ -readonly [K in keyof V]: ValueOf<V[K]> }, LabelsOf<V[keyof V]>> {
  const labels = new Set<string>();
  const take = (part: unknown): unknown => {
    if (!isLabelled(part)) return part;
    for (const label of part.labels) labels.add(label);
    return reveal(part);
  };
  const value = Array.isArray(parts)
    ? parts.map(take)
    : Object.fromEntries(Object.entries(parts).map(([key, part]) => [key, take(part)]));
  return seal(value, [...labels]) as never;
}

/**
 * One member of a labelled object, with the labels of the whole: a label is never dropped by
 * taking a part.
 *
 * ```ts
 * await users.insert({ id: field(signup, "id"), email: field(signup, "email") });
 * ```
 */
export function field<T, K extends keyof T, D extends string>(
  value: Labelled<T, D>,
  key: K,
): Labelled<T[K], D> {
  return seal(reveal(value)[key], value.labels);
}
