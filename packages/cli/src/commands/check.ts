/**
 * `consentedge check`: validates the declarations and judges the declared tier (protocol §4).
 */
import { appendFile } from "node:fs/promises";
import { baseFromCore, baseFromFile, baseFromGitRef, NO_BASE, type Base } from "../check/base.ts";
import { evaluateCheck, type CheckReport } from "../check/evaluate.ts";
import type { ConfigFile } from "../format/schemas.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import type { CliIo } from "../io.ts";
import { oidcAudience, resolveToken } from "../remote/oidc.ts";
import { renderCheckMarkdown } from "../report/markdown.ts";
import { renderCheckText } from "../report/text.ts";
import {
  compileProject,
  parseTier,
  printDiagnostics,
  printInvalid,
  resolveCommit,
  resolveRoot,
} from "./project.ts";

/** Options of `consentedge check`. */
export interface CheckOptions {
  root?: string | undefined;
  /** The declared tier; overrides `tier` in `consentedge.yaml`. */
  tier?: string | undefined;
  /** A JSON file with the base manifest. */
  base?: string | undefined;
  /** A git ref whose `privacy/` is compiled as the base. */
  baseRef?: string | undefined;
  /** Compare with nothing: every purpose is new. */
  noBase?: boolean | undefined;
  commit?: string | undefined;
  /** Bearer token for core, if it wants one for the published manifest. */
  token?: string | undefined;
  /** Print the report as JSON. */
  json?: boolean | undefined;
  /** Write a Markdown summary to `$GITHUB_STEP_SUMMARY`, or print it when that is not set. */
  summary?: boolean | undefined;
}

async function resolveBase(
  io: CliIo,
  root: string,
  options: CheckOptions,
  config: ConfigFile,
): Promise<Base> {
  const chosen = [
    options.base !== undefined,
    options.baseRef !== undefined,
    options.noBase === true,
  ];
  if (chosen.filter(Boolean).length > 1) {
    throw new UsageError("Use only one of --base, --base-ref and --no-base");
  }
  if (options.noBase) return NO_BASE;
  if (options.base !== undefined) return baseFromFile(io.cwd, options.base);
  if (options.baseRef !== undefined) return baseFromGitRef(root, options.baseRef);
  const token = await resolveToken(
    { flag: options.token, env: io.env, audience: oidcAudience(config.core), fetch: io.fetch },
    true,
  );
  return baseFromCore({
    core: config.core,
    app: config.app,
    fetch: io.fetch,
    ...(token === undefined ? {} : { token }),
  });
}

/**
 * Runs the check and returns the report, or the exit code when the declarations do not compile.
 * Throws `CliError` for wrong usage and for an unavailable base.
 */
export async function check(io: CliIo, options: CheckOptions): Promise<CheckReport | ExitCode> {
  const root = resolveRoot(io, options.root);
  const flagTier = parseTier(options.tier);
  const compiled = await compileProject(root, await resolveCommit(io, root, options.commit));
  if (!compiled.ok) {
    printDiagnostics(io, [...compiled.errors, ...compiled.warnings]);
    printInvalid(io, compiled.errors);
    return EXIT.invalid;
  }
  const base = await resolveBase(io, root, options, compiled.config);
  return evaluateCheck({
    manifest: compiled.manifest,
    manifestHash: compiled.hash,
    base: base.manifest,
    baseInfo: base.info,
    history: base.history,
    declared: flagTier ?? compiled.config.tier,
    warnings: compiled.warnings,
  });
}

/** The `check` command: runs {@link check}, prints the report, returns the exit code. */
export async function checkCommand(io: CliIo, options: CheckOptions): Promise<ExitCode> {
  const summaryFile = io.env["GITHUB_STEP_SUMMARY"];
  if (options.summary && options.json && !summaryFile) {
    throw new UsageError("--summary with --json needs GITHUB_STEP_SUMMARY to name a file");
  }
  const report = await check(io, options);
  if (typeof report === "number") return report;

  if (options.summary && summaryFile) await appendFile(summaryFile, renderCheckMarkdown(report));
  if (options.json) io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  else if (options.summary && !summaryFile) io.stdout(renderCheckMarkdown(report));
  else io.stdout(renderCheckText(report));
  return report.ok ? EXIT.ok : EXIT.failed;
}
