/**
 * Name pattern matching for the page script: the rule of protocol §3 ("Name patterns"), written
 * without dependencies so that the script stays small. `test/units.test.ts` holds it to
 * `matchesNamePattern` of the schema package.
 */

/** True when `name` matches `pattern`: `*` is any run of characters, everything else is literal. */
export function glob(pattern: string, name: string): boolean {
  const parts = pattern.split("*");
  const first = parts[0] ?? "";
  if (parts.length === 1) return first === name;
  const last = parts[parts.length - 1] ?? "";
  if (name.length < first.length + last.length) return false;
  if (!name.startsWith(first) || !name.endsWith(last)) return false;
  const end = name.length - last.length;
  let at = first.length;
  for (let index = 1; index < parts.length - 1; index += 1) {
    const part = parts[index] ?? "";
    const found = name.indexOf(part, at);
    if (found === -1 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

/** True when one of the patterns matches. */
export function globAny(patterns: readonly string[], name: string): boolean {
  return patterns.some((pattern) => glob(pattern, name));
}
