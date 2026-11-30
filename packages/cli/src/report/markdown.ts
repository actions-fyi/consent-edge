/**
 * The report of a check as Markdown, for the summary of a GitHub Actions job.
 */
import type { CheckReport } from "./report.ts";
import { statusLine } from "./text.ts";

/** Escapes what would break a table cell. */
function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function code(text: string): string {
  return `\`${text.replaceAll("`", "'")}\``;
}

function table(head: string[], rows: string[][]): string[] {
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
    "",
  ];
}

/** Renders the report as Markdown. */
export function markdownReport(report: CheckReport): string {
  const out: string[] = [
    `## consentedge check${report.app === undefined ? "" : `: ${report.app}`}`,
    "",
  ];
  out.push(`**${statusLine(report)}**`, "");
  if (report.graph) {
    const { nodes, edges, entries } = report.graph;
    out.push(
      `${nodes} nodes, ${edges} edges, ${entries} entries. Graph ${code(report.graph.hash)}.`,
      "",
    );
  }
  if (report.invalid.length > 0) {
    out.push("### Invalid", "");
    out.push(
      ...table(
        ["Where", "Code", "Message"],
        report.invalid.map((entry) => [
          [entry.file, entry.line].filter((part) => part !== undefined && part !== "").join(":"),
          code(entry.code),
          entry.message,
        ]),
      ),
    );
  }
  if (report.declarations.length > 0) {
    out.push("### Changed declarations", "");
    out.push(
      ...table(
        ["Declaration", "Change", "Tier", "Reasons"],
        report.declarations.map((entry) => [
          code(entry.declaration),
          entry.status,
          entry.tier,
          entry.reasons.map((reason) => reason.code).join(", "),
        ]),
      ),
    );
  }
  if (report.drift.length > 0) {
    out.push("### Drift", "", "The data paths changed and the declarations did not.", "");
    out.push(
      ...table(
        ["Where", "Difference", "Reason", "Declaration", "Tier"],
        report.drift.map((entry) => [
          entry.file === undefined ? "" : `${entry.file}:${entry.line}`,
          `${entry.element} ${entry.change}: ${code(entry.key)}`,
          entry.reason,
          entry.declaration === undefined ? "" : code(entry.declaration),
          entry.tier,
        ]),
      ),
    );
  }
  if (report.raise.length > 0) {
    out.push("### Revisions to raise", "");
    out.push(
      ...report.raise.map((entry) => `- ${code(entry.declaration)}: ${entry.from} to ${entry.to}`),
      "",
    );
  }
  if (report.stale.length > 0) {
    out.push("### Stale files", "", ...report.stale.map((file) => `- ${code(file)}`), "");
  }
  if (report.warnings.length > 0) {
    out.push("### Warnings", "", ...report.warnings.map((warning) => `- ${warning}`), "");
  }
  if (report.status === "failed") {
    out.push(
      "Run `consentedge update` after bringing `PRIVACY.md` in line, and commit the result.",
      "",
    );
  }
  return out.join("\n");
}
