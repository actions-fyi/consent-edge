/**
 * The check report for people reading a terminal.
 */
import type { CheckReport } from "../check/evaluate.ts";
import { formatDiagnostic } from "../diagnostics.ts";
import { describeBase, describeReason, reasonTarget } from "./describe.ts";

/** Renders a check report as plain text. */
export function renderCheckText(report: CheckReport): string {
  const lines = [
    `consentedge check: ${report.app}`,
    `  manifest  ${report.manifest}`,
    `  base      ${describeBase(report.base)}`,
    "",
  ];
  if (report.reasons.length === 0) {
    lines.push("No changes to the declarations.");
  } else {
    lines.push("Changes:");
    for (const reason of report.reasons) {
      lines.push(`  ${reason.tier.padEnd(9)} ${reasonTarget(reason)}: ${describeReason(reason)}`);
    }
  }
  lines.push(
    "",
    `Minimum tier:  ${report.tier.minimum}`,
    `Declared tier: ${report.tier.declared ?? "(none)"}`,
  );
  if (report.review.loweringProcessors.length > 0) {
    lines.push(
      "",
      `Review needed: new or changed lowering processor${report.review.loweringProcessors.length === 1 ? "" : "s"}: ${report.review.loweringProcessors.join(", ")}`,
    );
  }
  if (report.warnings.length > 0) lines.push("", ...report.warnings.map(formatDiagnostic));
  if (report.notes.length > 0) lines.push("", ...report.notes.map((note) => `Note: ${note}.`));
  lines.push("");
  if (report.ok) {
    lines.push("Check passed.");
  } else {
    lines.push("Check failed:", ...report.problems.map((problem) => `  - ${problem.message}`));
  }
  return `${lines.join("\n")}\n`;
}
