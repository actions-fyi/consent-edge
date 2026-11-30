/**
 * The report of a check as text for a terminal.
 */
import { formatDiagnostic } from "../diagnostics.ts";
import type { CheckReport, DriftEntry } from "./report.ts";

const REASONS: Readonly<Record<DriftEntry["reason"], (declaration: string) => string>> = {
  unlabelled: () => "touches no declaration",
  unknown_declaration: (declaration) => `touches ${declaration}, which is not declared`,
  declaration_unchanged: (declaration) => `touches ${declaration}, which did not change`,
};

/** One line for one drift entry. */
export function driftLine(entry: DriftEntry): string {
  const place = entry.file === undefined ? "" : `${entry.file}:${entry.line}:${entry.column}: `;
  const why = REASONS[entry.reason](entry.declaration ?? "");
  return `${place}${entry.element} ${entry.change}: ${entry.key} ${why} [${entry.reason}, ${entry.tier}]`;
}

/** The headline of a status. */
export function statusLine(report: CheckReport): string {
  if (report.status === "ok") return "ok: the data paths and the declarations agree";
  if (report.status === "invalid") return "invalid: repair the errors above first";
  return "failed: the repository is not in line";
}

/** Renders the report as text. */
export function textReport(report: CheckReport): string {
  const out: string[] = [];
  if (report.app !== undefined && report.graph) {
    const { nodes, edges, entries, background } = report.graph;
    out.push(
      `consentedge check: ${report.app}`,
      `  ${nodes} nodes, ${edges} edges, ${entries} entries, ${background.length} background handlers`,
      `  graph ${report.graph.hash}`,
      "",
    );
  }
  if (report.invalid.length > 0) {
    out.push(...report.invalid.map(formatDiagnostic), "");
  }
  if (report.app !== undefined && !report.locked) {
    out.push('No lock file yet: every data path is new. Run "consentedge update".', "");
  }
  if (report.declarations.length > 0) {
    out.push("Changed declarations:");
    for (const entry of report.declarations) {
      const reasons = entry.reasons
        .map((reason) =>
          reason.subject === undefined ? reason.code : `${reason.code} ${reason.subject}`,
        )
        .join(", ");
      out.push(`  ${entry.declaration}: ${entry.status}, ${entry.tier} (${reasons})`);
    }
    out.push("");
  }
  if (report.drift.length > 0) {
    out.push("Drift: the data paths changed and the declarations did not.");
    out.push(...report.drift.map((entry) => `  ${driftLine(entry)}`));
    out.push(
      "  Change the declarations in PRIVACY.md so that they cover the change, or take it back.",
      "",
    );
  }
  if (report.raise.length > 0) {
    out.push('Revisions to raise (run "consentedge update"):');
    out.push(
      ...report.raise.map((entry) => `  ${entry.declaration}: ${entry.from} -> ${entry.to}`),
    );
    out.push("");
  }
  if (report.stale.length > 0) {
    out.push('Stale files (run "consentedge update"):');
    out.push(...report.stale.map((file) => `  ${file}`), "");
  }
  if (report.warnings.length > 0) {
    out.push(...report.warnings.map((warning) => `warning: ${warning}`), "");
  }
  out.push(statusLine(report));
  return `${out.join("\n")}\n`;
}
