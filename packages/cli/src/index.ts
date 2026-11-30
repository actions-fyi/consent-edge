/**
 * `@consentedge/cli` as a library: the commands and their pieces, for tests and other tools.
 * Protocol types and functions come only from `@consentedge/schema`; the data-path graph is
 * built by `@consentedge/analyzer`.
 */
export { run, USAGE, COMMANDS, type CommandName } from "./cli.ts";
export { processIo, type CliIo } from "./io.ts";
export { EXIT, type ExitCode } from "./exit-codes.ts";
export { CliError, InvalidError, UsageError } from "./errors.ts";
export { formatDiagnostic, sortDiagnostics, type Diagnostic } from "./diagnostics.ts";
export {
  inspect,
  PRIVACY_FILE_NAME,
  type InspectOptions,
  type Inspection,
  type InvalidPolicy,
  type LocatedIssue,
} from "./inspect.ts";
export {
  BUILD_FILE_NAME,
  generate,
  LOCK_FILE_NAME,
  renderBuildModule,
  ROUTES_FILE_NAME,
  type BuildValue,
  type GeneratedFile,
  type GenerateInput,
} from "./generate.ts";
export { raiseRevisions, type Raise } from "./revision.ts";
export { checkReport, raises, type CheckReport, type DriftEntry } from "./report/report.ts";
export { textReport } from "./report/text.ts";
export { markdownReport } from "./report/markdown.ts";
export { runCheck, type CheckOptions } from "./commands/check.ts";
export { type UpdateOptions } from "./commands/update.ts";
export { type InitOptions } from "./commands/init.ts";
export { privacyTemplate, workflowTemplate, WORKFLOW_PATH } from "./init/templates.ts";
