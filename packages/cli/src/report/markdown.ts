/**
 * The check report as GitHub-flavoured Markdown, for the job summary.
 */
import type { CheckReport } from "../check/evaluate.ts";
import { formatDiagnostic } from "../diagnostics.ts";
import { describeBase, describeReason, reasonTarget } from "./describe.ts";

/** Escapes text for a Markdown table cell. */
function cell(text: string): string {
  return text.replace(/[\\|`*_<>[\]]/g, "\\$&").replace(/\s*\n\s*/g, " ");
}

function code(text: string): string {
  return `\`${text.replace(/`/g, "")}\``;
}

/** Renders a check report as GitHub-flavoured Markdown. */
export function renderCheckMarkdown(report: CheckReport): string {
  const lines = [
    `## consentedge check: ${report.ok ? "passed" : "failed"}`,
    "",
    "| | |",
    "| --- | --- |",
    `| App | ${code(report.app)} |`,
    `| Minimum tier | **${report.tier.minimum}** |`,
    `| Declared tier | ${report.tier.declared === null ? "_none_" : `**${report.tier.declared}**`} |`,
    `| Manifest | ${code(report.manifest)} |`,
    `| Base | ${cell(describeBase(report.base))} |`,
    "",
  ];
  if (!report.ok) {
    lines.push(
      "### Problems",
      "",
      ...report.problems.map((problem) => `- ${cell(problem.message)}`),
      "",
    );
  }
  if (report.review.loweringProcessors.length > 0) {
    lines.push(
      "> [!WARNING]",
      `> Review needed: new or changed lowering processors: ${report.review.loweringProcessors.map(code).join(", ")}`,
      "",
    );
  }
  lines.push("### Changes", "");
  if (report.reasons.length === 0) {
    lines.push("No changes to the declarations.", "");
  } else {
    lines.push("| Tier | Purpose or feature | Change |", "| --- | --- | --- |");
    for (const reason of report.reasons) {
      lines.push(
        `| ${reason.tier} | ${code(reasonTarget(reason))} | ${cell(describeReason(reason))} |`,
      );
    }
    lines.push("");
  }
  if (report.warnings.length > 0) {
    lines.push(
      "### Warnings",
      "",
      ...report.warnings.map((w) => `- ${cell(formatDiagnostic(w))}`),
      "",
    );
  }
  if (report.notes.length > 0) {
    lines.push(...report.notes.map((note) => `- ${cell(note)}`), "");
  }
  return lines.join("\n");
}
