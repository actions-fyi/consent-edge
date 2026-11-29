/**
 * `@consentedge/cli` as a library: the compile step and the pieces of the commands, for tests and
 * other tools. Protocol types and functions come only from `@consentedge/schema`.
 */
export { run, USAGE, COMMANDS, type CommandName } from "./cli.ts";
export { processIo, type CliIo } from "./io.ts";
export { EXIT, type ExitCode } from "./exit-codes.ts";
export { CliError, UnavailableError, UsageError } from "./errors.ts";
export {
  formatDiagnostic,
  sortDiagnostics,
  type Diagnostic,
  type Position,
} from "./diagnostics.ts";

export {
  compileDeclarations,
  PLACEHOLDER_COMMIT,
  type Compiled,
  type CompileOptions,
  type CompileResult,
} from "./compile/compile.ts";
export {
  resolveVariables,
  type ResolvedText,
  type UnresolvedVariable,
} from "./compile/template.ts";
export { fileSystemReader, memoryReader, PRIVACY_DIR, type SourceReader } from "./source/reader.ts";
export { gitRefSource, headCommit, type GitSource } from "./source/git.ts";

export {
  ConfigFileSchema,
  DEFAULT_MODULE_PATH,
  FeaturesFileSchema,
  FILE_SCHEMAS,
  LoweringFileSchema,
  PurposeFileSchema,
  SectionDeclarationSchema,
  StoresFileSchema,
  type ConfigFile,
  type FeaturesFile,
  type LoweringFile,
  type PurposeFile,
  type StoresFile,
} from "./format/schemas.ts";
export { parseYaml, validateYaml, type YamlSource } from "./format/yaml.ts";

export {
  evaluateCheck,
  type BaseInfo,
  type CheckInput,
  type CheckProblem,
  type CheckReport,
} from "./check/evaluate.ts";
export { check, type CheckOptions } from "./commands/check.ts";
export { MANIFEST_PATH, type BuildOptions } from "./commands/build.ts";
export type { PushOptions } from "./commands/push.ts";
export type { InitOptions } from "./commands/init.ts";
export { renderCheckMarkdown } from "./report/markdown.ts";
export { renderCheckText } from "./report/text.ts";
export { renderManifestJson, renderModule } from "./generate/render.ts";
export { fetchCurrentManifest, submitManifest, type CoreClientOptions } from "./remote/core.ts";
export { oidcAudience, requestOidcToken, resolveToken, TOKEN_ENV } from "./remote/oidc.ts";
