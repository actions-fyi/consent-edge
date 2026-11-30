/**
 * The report of `consentedge check`: one plain object, printed as JSON with `--json` and
 * rendered as text or Markdown otherwise.
 */
import {
  hashGraph,
  LOCK_FILE_NAME,
  type ChangeCode,
  type DeclarationId,
  type DriftReason,
  type GraphDifference,
  type Tier,
} from "@consentedge/schema";
import { sortDiagnostics, type Diagnostic } from "../diagnostics.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import type { Inspection, InvalidPolicy } from "../inspect.ts";

/** A difference of the graph that no difference of the declarations matches. */
export interface DriftEntry {
  element: GraphDifference["element"];
  change: GraphDifference["change"];
  /** A node's ID, an edge as `from -> to`, an entry as `METHOD path`. */
  key: string;
  reason: DriftReason;
  /** The declaration concerned; absent when the difference touches none. */
  declaration?: DeclarationId;
  tier: Tier;
  /** Where the node is, or the node an edge leads to, when it is in the current code. */
  file?: string;
  line?: number;
  column?: number;
}

/** The report of a check. */
export interface CheckReport {
  /** `ok`: nothing to do. `failed`: drift, a revision to raise or a stale file. `invalid`: repair first. */
  status: "ok" | "failed" | "invalid";
  /** The exit code that goes with the status. */
  exit: ExitCode;
  /** The app's slug; absent when `PRIVACY.md` could not be read. */
  app?: string;
  /** What is invalid: in `PRIVACY.md`, the lock file, the project or the graph. */
  invalid: Diagnostic[];
  /** The current graph in numbers. */
  graph?: {
    hash: string;
    nodes: number;
    edges: number;
    entries: number;
    /** Queue and scheduled handlers. The graph has no entry for them. */
    background: { kind: string; at: string; inputs: string[] }[];
  };
  /** Whether the repository has a lock file. */
  locked: boolean;
  /** The declarations that differ from the lock file's. */
  declarations: {
    declaration: DeclarationId;
    status: "changed" | "added" | "removed";
    tier: Tier;
    reasons: { code: ChangeCode; tier: Tier; subject?: string }[];
  }[];
  /** Every structural difference between the lock file's graph and the current one. */
  differences: GraphDifference[];
  /** The differences no change of a declaration matches. */
  drift: DriftEntry[];
  /** The revisions that must be raised. `consentedge update` raises them. */
  raise: { declaration: DeclarationId; from: number; to: number }[];
  /** What does not fail the check but will matter later. */
  warnings: string[];
  /** The generated files that are missing or out of date. */
  stale: string[];
}

function exitOf(status: CheckReport["status"]): ExitCode {
  return status === "ok" ? EXIT.ok : status === "failed" ? EXIT.failed : EXIT.invalid;
}

/** The revision each declaration to raise goes to: one above what the lock file holds. */
export function raises(inspection: Inspection): CheckReport["raise"] {
  return inspection.raise.flatMap((declaration) => {
    const locked = inspection.lock?.declarations.find((entry) => entry.id === declaration);
    const current = inspection.declarations.find((entry) => entry.id === declaration);
    if (!current) return [];
    const from = current.revision;
    return [{ declaration, from, to: Math.max(from, locked?.revision ?? from) + 1 }];
  });
}

/** The report for a policy that could not be read. */
export function invalidPolicyReport(result: InvalidPolicy): CheckReport {
  return {
    status: "invalid",
    exit: EXIT.invalid,
    invalid: sortDiagnostics(result.diagnostics),
    locked: false,
    declarations: [],
    differences: [],
    drift: [],
    raise: [],
    warnings: [],
    stale: [],
  };
}

/** Builds the report of an inspection. */
export async function checkReport(inspection: Inspection): Promise<CheckReport> {
  const { analysis, comparison, drift } = inspection;
  const invalid: Diagnostic[] = [
    ...inspection.lockIssues,
    ...inspection.problems,
    ...inspection.validity.map((issue) => {
      const diagnostic: Diagnostic = {
        code: issue.code,
        file: issue.file ?? "",
        message: issue.note === undefined ? issue.message : `${issue.message}. ${issue.note}`,
      };
      if (issue.line !== undefined) diagnostic.line = issue.line;
      if (issue.column !== undefined) diagnostic.column = issue.column;
      return diagnostic;
    }),
    ...comparison.errors
      .filter((error) => error.code === "revision_decreased")
      .map((error) => {
        const diagnostic: Diagnostic = {
          code: error.code,
          file: "PRIVACY.md",
          message: error.message,
        };
        const line =
          error.declaration === undefined ? undefined : inspection.lines[error.declaration];
        if (line !== undefined) diagnostic.line = line;
        return diagnostic;
      }),
  ];

  const warnings = comparison.errors
    .filter((error) => error.code === "revision_raised_without_breaking_change")
    .map(
      (error) =>
        `${error.message}. A policy version with this is not approved (protocol §5), unless a breaking change of the data paths raised it.`,
    );
  if (analysis.graph.entries.length === 0) {
    warnings.push("The app has no route: the route map is empty.");
  }

  const located = (difference: GraphDifference): Pick<DriftEntry, "file" | "line" | "column"> => {
    const node =
      difference.element === "node"
        ? difference.key
        : difference.element === "edge"
          ? difference.key.split(" -> ")[1]
          : undefined;
    const location = node === undefined ? undefined : analysis.locations[node];
    return location ? { file: location.file, line: location.line, column: location.column } : {};
  };

  const stale = inspection.stale;
  const status: CheckReport["status"] =
    invalid.length > 0
      ? "invalid"
      : drift.drift.length > 0 || inspection.raise.length > 0 || stale.length > 0
        ? "failed"
        : "ok";
  return {
    status,
    exit: exitOf(status),
    app: inspection.policy.app,
    invalid: sortDiagnostics(invalid),
    graph: {
      hash: await hashGraph(analysis.graph),
      nodes: analysis.graph.nodes.length,
      edges: analysis.graph.edges.length,
      entries: analysis.graph.entries.length,
      background: analysis.background,
    },
    locked: inspection.lock !== null,
    declarations: comparison.declarations.flatMap((entry) =>
      entry.status === "unchanged" || entry.change === "unchanged"
        ? []
        : [
            {
              declaration: entry.declaration,
              status: entry.status,
              tier: entry.change,
              reasons: entry.reasons.map((reason) => ({
                code: reason.code,
                tier: reason.tier,
                ...(reason.subject === undefined ? {} : { subject: reason.subject }),
              })),
            },
          ],
    ),
    differences: inspection.graphDiff.differences,
    drift: drift.drift.map((entry) => {
      const { element, change, key } = entry.difference;
      const found: DriftEntry = { element, change, key, reason: entry.reason, tier: entry.tier };
      if (entry.declaration !== undefined) found.declaration = entry.declaration;
      return Object.assign(found, located(entry.difference));
    }),
    raise: raises(inspection),
    warnings,
    stale,
  };
}

/** The name of the lock file, for messages. */
export { LOCK_FILE_NAME };
