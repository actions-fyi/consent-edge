/**
 * `consentedge check`: reads `PRIVACY.md`, analyzes the code, validates the graph, compares both
 * with the lock file and reports drift, the revisions to raise and stale files. Writes nothing to
 * the repository.
 */
import { appendFile } from "node:fs/promises";
import type { ExitCode } from "../exit-codes.ts";
import { inspect } from "../inspect.ts";
import type { CliIo } from "../io.ts";
import { markdownReport } from "../report/markdown.ts";
import { checkReport, invalidPolicyReport, type CheckReport } from "../report/report.ts";
import { textReport } from "../report/text.ts";
import { resolveRoot } from "./project.ts";

/** Options of `consentedge check`. */
export interface CheckOptions {
  root?: string | undefined;
  tsconfig?: string | undefined;
  module?: string | undefined;
  /** Print the report as JSON. */
  json?: boolean | undefined;
  /** Write a Markdown report to `$GITHUB_STEP_SUMMARY`, or print it when that is not set. */
  summary?: boolean | undefined;
}

/** Runs the check and returns its report, without printing. */
export async function runCheck(io: CliIo, options: CheckOptions): Promise<CheckReport> {
  const inspection = await inspect({
    root: resolveRoot(io, options.root),
    tsconfig: options.tsconfig,
    module: options.module,
  });
  return inspection.ok ? checkReport(inspection) : invalidPolicyReport(inspection);
}

/** The `check` command. */
export async function checkCommand(io: CliIo, options: CheckOptions): Promise<ExitCode> {
  const report = await runCheck(io, options);
  const summaryFile = io.env["GITHUB_STEP_SUMMARY"];
  if (options.summary && summaryFile) {
    await appendFile(summaryFile, `${markdownReport(report)}\n`);
  }
  if (options.json) {
    io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  } else if (options.summary && !summaryFile) {
    io.stdout(`${markdownReport(report)}\n`);
  } else {
    io.stdout(textReport(report));
  }
  return report.exit;
}
