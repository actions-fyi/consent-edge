/**
 * Template variables in sections (protocol §3: "resolved at publish time, never at request
 * time"). The CLI resolves them when it compiles, from `variables` in `consentedge.yaml`.
 */

const VARIABLE = /\{\{\s*([^{}\s]+)\s*\}\}/g;

/** A variable a section uses and the configuration does not define. */
export interface UnresolvedVariable {
  name: string;
  /** 1-based line of the use. */
  line: number;
  /** 1-based column of the use. */
  column: number;
}

/** The result of {@link resolveVariables}. */
export interface ResolvedText {
  text: string;
  unresolved: UnresolvedVariable[];
}

/**
 * Replaces every `{{name}}` (spaces inside the braces allowed) with its value. Values are inserted
 * as they are and are not scanned again. Unknown names are left in place and reported.
 */
export function resolveVariables(
  text: string,
  variables: Readonly<Record<string, string>>,
): ResolvedText {
  const unresolved: UnresolvedVariable[] = [];
  const resolved = text.replace(VARIABLE, (match, name: string, offset: number) => {
    if (Object.hasOwn(variables, name)) return variables[name] as string;
    const before = text.slice(0, offset);
    const line = before.split("\n").length;
    unresolved.push({ name, line, column: offset - before.lastIndexOf("\n") });
    return match;
  });
  return { text: resolved, unresolved };
}
