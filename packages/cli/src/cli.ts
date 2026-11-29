/**
 * The command line: parses arguments, runs a command, maps errors to exit codes.
 */
import { parseArgs, type ParseArgsConfig } from "node:util";
import { buildCommand } from "./commands/build.ts";
import { checkCommand } from "./commands/check.ts";
import { initCommand } from "./commands/init.ts";
import { pushCommand } from "./commands/push.ts";
import { CliError, UsageError } from "./errors.ts";
import { EXIT, type ExitCode } from "./exit-codes.ts";
import type { CliIo } from "./io.ts";

/** The usage text printed by `consentedge --help`. */
export const USAGE = `Usage: consentedge <command> [options]

Commands:
  init     Scaffold privacy/, a GitHub Actions workflow and a CODEOWNERS hint
  check    Validate the declarations and judge the declared tier against the last published manifest
  build    Write privacy/.generated/manifest.json and the TypeScript module the app imports
  push     Submit the manifest and its sections to core

Options for every command:
  --root <dir>           The project root, which holds privacy/ (default: the working directory)
  -h, --help             Show this text

init:
  --app <slug>           The app's slug (default: from the directory name)
  --core <url>           Core's base URL
  --force                Overwrite existing files

check:
  --tier <tier>          The declared tier: editorial, additive or breaking (default: "tier" in
                         privacy/consentedge.yaml)
  --base <file>          Compare with a manifest in a JSON file instead of asking core
  --base-ref <ref>       Compare with the declarations at a git ref
  --no-base              Compare with nothing: every purpose is new
  --commit <sha>         The commit to stamp the manifest with (default: GITHUB_SHA, else HEAD)
  --token <token>        Bearer token for core (default: CONSENTEDGE_TOKEN, else GitHub OIDC if
                         the job may request it, else none)
  --json                 Print the report as JSON
  --summary              Append a Markdown report to $GITHUB_STEP_SUMMARY; print it if unset

build:
  --module <path>        Where to write the module (default: "build.module" in
                         privacy/consentedge.yaml, else src/consentedge.generated.ts)
  --commit <sha>         The commit to stamp the manifest with (default: 0000000)
  --check                Write nothing; fail if the generated files are stale

push:
  --tier <tier>          The declared tier (default: "tier" in privacy/consentedge.yaml)
  --commit <sha>         The commit to stamp the manifest with (default: GITHUB_SHA, else HEAD)
  --token <token>        Bearer token (default: CONSENTEDGE_TOKEN, else a GitHub Actions OIDC
                         token requested with core's URL as audience)
  --audience <value>     Audience of the OIDC token (default: "core" in privacy/consentedge.yaml)
  --effective-at <time>  When the policy versions take effect, e.g. 2026-12-15T00:00:00.000Z
  --dry-run              Print the request body; send nothing
  --json                 Print core's answer as JSON

Exit codes:
  0  success
  1  check failed: tier missing or too low, revision rule violated, or generated file stale
  2  wrong usage
  3  invalid declarations (the messages name file and line)
  4  core, the token endpoint, the base manifest or the git ref is unavailable
`;

type Options = NonNullable<ParseArgsConfig["options"]>;

const COMMON = {
  root: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies Options;

const OPTIONS = {
  init: {
    ...COMMON,
    app: { type: "string" },
    core: { type: "string" },
    force: { type: "boolean" },
  },
  check: {
    ...COMMON,
    tier: { type: "string" },
    base: { type: "string" },
    "base-ref": { type: "string" },
    "no-base": { type: "boolean" },
    commit: { type: "string" },
    token: { type: "string" },
    json: { type: "boolean" },
    summary: { type: "boolean" },
  },
  build: {
    ...COMMON,
    module: { type: "string" },
    commit: { type: "string" },
    check: { type: "boolean" },
  },
  push: {
    ...COMMON,
    tier: { type: "string" },
    commit: { type: "string" },
    token: { type: "string" },
    audience: { type: "string" },
    "effective-at": { type: "string" },
    "dry-run": { type: "boolean" },
    json: { type: "boolean" },
  },
} as const satisfies Record<string, Options>;

/** The commands of the CLI. */
export const COMMANDS = ["init", "check", "build", "push"] as const;
/** The name of a command. */
export type CommandName = (typeof COMMANDS)[number];

function parse<Name extends CommandName>(name: Name, args: string[]) {
  try {
    return parseArgs({ args, options: OPTIONS[name], allowPositionals: false, strict: true })
      .values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

async function dispatch(io: CliIo, command: string, args: string[]): Promise<ExitCode> {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(USAGE);
    return EXIT.ok;
  }
  switch (command) {
    case "init":
      return initCommand(io, parse("init", args));
    case "check": {
      const values = parse("check", args);
      return checkCommand(io, {
        ...values,
        baseRef: values["base-ref"],
        noBase: values["no-base"],
      });
    }
    case "build":
      return buildCommand(io, parse("build", args));
    case "push": {
      const values = parse("push", args);
      return pushCommand(io, {
        ...values,
        effectiveAt: values["effective-at"],
        dryRun: values["dry-run"],
      });
    }
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

/**
 * Runs the CLI with the given arguments (without `node` and the script) and returns the exit
 * code. Never throws for expected failures: they are written to `io.stderr`.
 */
export async function run(argv: readonly string[], io: CliIo): Promise<ExitCode> {
  const [command, ...args] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    io.stdout(USAGE);
    return command === undefined ? EXIT.usage : EXIT.ok;
  }
  try {
    return await dispatch(io, command, args);
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr(`consentedge: ${error.message}\n`);
      if (error instanceof UsageError) io.stderr('Run "consentedge --help" for usage.\n');
      return error.exitCode;
    }
    throw error;
  }
}
