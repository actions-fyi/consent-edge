/**
 * Name patterns: the simple globs that declare cookie names and local-storage keys
 * (protocol §3, "Name patterns").
 */
import * as v from "valibot";

/** Longest name pattern, in characters. */
export const MAX_NAME_PATTERN_LENGTH = 128;

const PATTERN_CHARACTERS = /^[!-+--~]+$/;

/** A name pattern, e.g. `_perf_*` or `session`. */
export type NamePattern = string;

/**
 * Says why a string is not a name pattern, or `null` if it is one (protocol §3):
 *
 * - 1 to 128 characters, each a printable ASCII character (U+0021 to U+007E) other than `,`;
 * - `*` is the wildcard; two wildcards never stand next to each other;
 * - at least one character is not a wildcard, so that no pattern matches every name.
 */
export function namePatternProblem(value: string): string | null {
  if (value.length === 0) return "A name pattern is not empty";
  if (value.length > MAX_NAME_PATTERN_LENGTH) {
    return `A name pattern has at most ${MAX_NAME_PATTERN_LENGTH} characters`;
  }
  if (!PATTERN_CHARACTERS.test(value)) {
    return "A name pattern consists of printable ASCII characters without spaces and commas";
  }
  if (value.includes("**")) return "Two wildcards must not stand next to each other";
  if (value.replaceAll("*", "").length === 0) {
    return "A name pattern needs at least one character that is not a wildcard";
  }
  return null;
}

/** True for a well-formed name pattern (protocol §3). */
export function isNamePattern(value: unknown): value is NamePattern {
  return typeof value === "string" && namePatternProblem(value) === null;
}

/** Valibot schema for a name pattern (protocol §3). */
export const NamePatternSchema = v.pipe(
  v.string(),
  v.check((value: string) => isNamePattern(value), "Expected a name pattern such as _perf_*"),
);

/**
 * True when a pattern matches a name (protocol §3). The whole name must match. `*` matches any
 * sequence of UTF-16 code units, including the empty one; every other character matches itself.
 * The comparison is by code unit: case matters, and nothing is normalised or decoded. A name
 * with characters a pattern cannot contain (a space, a comma, non-ASCII) is matched only where a
 * wildcard covers them.
 *
 * Throws a `TypeError` if the pattern is not well-formed.
 */
export function matchesNamePattern(pattern: NamePattern, name: string): boolean {
  if (!isNamePattern(pattern)) throw new TypeError("Not a name pattern");
  const parts = pattern.split("*");
  const first = parts[0] ?? "";
  if (parts.length === 1) return name === first;
  const last = parts.at(-1) ?? "";
  if (name.length < first.length + last.length) return false;
  if (!name.startsWith(first) || !name.endsWith(last)) return false;
  // The middle parts are found left to right, each at its earliest position: if any assignment
  // of the wildcards matches, this one does.
  let position = first.length;
  const end = name.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = name.indexOf(part, position);
    if (found === -1 || found + part.length > end) return false;
    position = found + part.length;
  }
  return true;
}

/**
 * How specific a pattern is: the number of its characters that are not wildcards. Where several
 * patterns match one name, the most specific one is named (protocol §9, "Cookies and storage").
 */
export function namePatternSpecificity(pattern: NamePattern): number {
  return pattern.replaceAll("*", "").length;
}
