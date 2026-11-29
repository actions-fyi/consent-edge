/**
 * Section files: read the Markdown, resolve template variables, normalise and hash (protocol §3).
 */
import { hashSection, normalizeSectionText, type Hash } from "@consentedge/schema";
import type { Diagnostic } from "../diagnostics.ts";
import type { SourceReader } from "../source/reader.ts";
import { displayPath } from "./load.ts";
import { resolveVariables } from "./template.ts";

/** The longest section text core accepts, in characters (the limit of the submit request). */
export const MAX_SECTION_LENGTH = 200_000;

/** A section ready for the manifest and for publication. */
export interface CompiledSection {
  hash: Hash;
  /** The text with variables resolved, normalised: exactly what the hash covers. */
  text: string;
}

/**
 * Compiles one section file. `path` is relative to `privacy/`. Returns `undefined` when the file
 * is missing (the caller reports that against the declaration that names it); other problems are
 * pushed to `errors`.
 */
export async function compileSection(
  reader: SourceReader,
  path: string,
  variables: Readonly<Record<string, string>>,
  errors: Diagnostic[],
): Promise<CompiledSection | "missing" | "invalid"> {
  const raw = await reader.read(path);
  if (raw === undefined) return "missing";
  const file = displayPath(path);
  const resolved = resolveVariables(raw, variables);
  for (const variable of resolved.unresolved) {
    errors.push({
      severity: "error",
      code: "unresolved_variable",
      file,
      line: variable.line,
      column: variable.column,
      message: `Template variable {{${variable.name}}} has no value. Define it under "variables" in ${displayPath("consentedge.yaml")}`,
    });
  }
  const text = normalizeSectionText(resolved.text);
  if (text === "") {
    errors.push({
      severity: "error",
      code: "empty_section",
      file,
      line: 1,
      message: "The section is empty",
    });
  }
  if (text.length > MAX_SECTION_LENGTH) {
    errors.push({
      severity: "error",
      code: "section_too_long",
      file,
      line: 1,
      message: `The section has ${text.length} characters; the limit is ${MAX_SECTION_LENGTH}`,
    });
  }
  if (resolved.unresolved.length > 0 || text === "" || text.length > MAX_SECTION_LENGTH) {
    return "invalid";
  }
  return { hash: await hashSection(text), text };
}
