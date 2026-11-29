/**
 * JSON Canonicalization Scheme, RFC 8785 (protocol §1: "Canonical form for hashing").
 */

/** A value that has a JSON representation. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

/** Thrown when a value has no canonical JSON form. */
export class CanonicalizationError extends TypeError {
  override readonly name = "CanonicalizationError";
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serializeString(value: string, path: string): string {
  // RFC 8785 §3.2.2.2 has the same escaping rules as ECMAScript's JSON.stringify, except that
  // lone surrogates are an error rather than being escaped.
  if (!value.isWellFormed()) {
    throw new CanonicalizationError(`Lone surrogate in string at ${path}`);
  }
  return JSON.stringify(value);
}

function serialize(value: unknown, path: string, seen: Set<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new CanonicalizationError(`Non-finite number at ${path}`);
      }
      // RFC 8785 §3.2.2.3: ECMAScript Number-to-String. JSON.stringify also maps -0 to "0".
      return JSON.stringify(value);
    case "string":
      return serializeString(value, path);
    case "object":
      break;
    default:
      throw new CanonicalizationError(`Unsupported ${typeof value} at ${path}`);
  }
  if (seen.has(value)) throw new CanonicalizationError(`Cycle at ${path}`);
  seen.add(value);
  let out: string;
  if (Array.isArray(value)) {
    out = `[${value.map((item, index) => serialize(item, `${path}[${index}]`, seen)).join(",")}]`;
  } else if (isPlainObject(value)) {
    // RFC 8785 §3.2.3: sort by UTF-16 code units, which is how ECMAScript compares strings.
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    out = `{${keys
      .map((key) => {
        const keyPath = `${path}.${key}`;
        return `${serializeString(key, keyPath)}:${serialize(value[key], keyPath, seen)}`;
      })
      .join(",")}}`;
  } else {
    throw new CanonicalizationError(`Unsupported object at ${path}: only plain objects and arrays`);
  }
  seen.delete(value);
  return out;
}

/**
 * Serialises a JSON value in the canonical form of RFC 8785 (protocol §1).
 *
 * Numbers are written as ECMAScript does, object keys are sorted by UTF-16 code units, and no
 * whitespace is emitted. Object properties whose value is `undefined` are left out, as
 * `JSON.stringify` does. Anything else without a JSON form throws {@link CanonicalizationError}:
 * non-finite numbers, lone surrogates, `undefined` in arrays, bigints, functions, symbols, cycles
 * and objects that are not plain (`Date`, `Map`, class instances).
 */
export function canonicalize(value: unknown): string {
  return serialize(value, "$", new Set());
}
