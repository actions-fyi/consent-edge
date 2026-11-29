/**
 * Template variables in sections (protocol §3: "Template variables in sections
 * (`{{controller.name}}`) are resolved at publish time, never at request time").
 */

/** A variable name: dot-separated lowercase segments, e.g. `controller.name`. */
export const VARIABLE_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** The outcome of {@link resolveTemplate}. */
export interface ResolvedTemplate {
  /** The text with every known variable replaced. */
  text: string;
  /** Names that have no value, and placeholders that are not variable names. Sorted, distinct. */
  missing: string[];
}

/** The distinct variable names a text uses, in order of first use. */
export function templateVariables(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""))];
}

/**
 * Replaces each `{{name}}` with its value. A text without placeholders comes back unchanged. A
 * placeholder without a value stays in the text and is reported in `missing`, so the caller can
 * refuse to create a version from it.
 */
export function resolveTemplate(
  text: string,
  variables: Readonly<Record<string, string>>,
): ResolvedTemplate {
  const missing = new Set<string>();
  const resolved = text.replace(PLACEHOLDER, (placeholder, name: string) => {
    // Own properties only: `constructor` is not a variable.
    const value =
      VARIABLE_NAME.test(name) && Object.hasOwn(variables, name) ? variables[name] : undefined;
    if (typeof value !== "string") {
      missing.add(name);
      return placeholder;
    }
    return value;
  });
  return { text: resolved, missing: [...missing].toSorted() };
}
