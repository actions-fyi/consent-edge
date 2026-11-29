/**
 * Diagnostics: problems found in the declaration files, each naming file and line.
 */

/** One problem in a file under `privacy/`. */
export interface Diagnostic {
  /** Errors stop compilation; warnings do not. */
  severity: "error" | "warning";
  /** A stable machine-readable code, e.g. `yaml_syntax`, `schema`, `unknown_purpose`. */
  code: string;
  /** Path of the file, relative to the project root, with forward slashes. */
  file: string;
  /** 1-based line, when the problem has a place in the file. */
  line?: number;
  /** 1-based column, when known. */
  column?: number;
  message: string;
}

/** A place in a file. */
export interface Position {
  line: number;
  column: number;
}

/** Formats a diagnostic the way compilers do: `file:line:column: severity: message [code]`. */
export function formatDiagnostic(diagnostic: Diagnostic): string {
  const place = [diagnostic.file, diagnostic.line, diagnostic.column]
    .filter((part) => part !== undefined)
    .join(":");
  return `${place}: ${diagnostic.severity}: ${diagnostic.message} [${diagnostic.code}]`;
}

/** Orders diagnostics by file, line and column, so output is stable. */
export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].toSorted(
    (a, b) =>
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.column ?? 0) - (b.column ?? 0),
  );
}
