/**
 * Diagnostics: problems found in a file of the repository, each naming file and line.
 */

/** One problem. */
export interface Diagnostic {
  /** A stable machine-readable code, e.g. `missing_attribute`, `input_around_sdk`. */
  code: string;
  /** Path of the file, relative to the project root, with forward slashes. */
  file: string;
  /** Line, counted from 1, when the problem has a place in the file. */
  line?: number;
  /** Column, counted from 1, when known. */
  column?: number;
  message: string;
}

/** Formats a diagnostic the way compilers do: `file:line:column: error: message [code]`. */
export function formatDiagnostic(diagnostic: Diagnostic): string {
  const place = [diagnostic.file, diagnostic.line, diagnostic.column]
    .filter((part) => part !== undefined && part !== "")
    .join(":");
  return `${place === "" ? "" : `${place}: `}error: ${diagnostic.message} [${diagnostic.code}]`;
}

/** Orders diagnostics by file, line and column, so output is stable. */
export function sortDiagnostics<T extends Diagnostic>(diagnostics: readonly T[]): T[] {
  return diagnostics.toSorted(
    (a, b) =>
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.column ?? 0) - (b.column ?? 0) ||
      (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
  );
}
