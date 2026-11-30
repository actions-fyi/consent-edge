/**
 * The command line: parses arguments, runs a command, maps errors to exit codes.
 */
import { parseArgs, type ParseArgsConfig } from "node:util";
import { checkCommand } from "./commands/check.ts";
import { initCommand } from "./commands/init.ts";
import { updateCommand } from "./commands/update.ts";
import { CliError, UsageError } from "./errors.ts";
import { EXIT, type ExitCode } from "./exit-codes.ts";
import type { CliIo } from "./io.ts";

/** The usage text printed by `consentedge --help`. */
export const USAGE = `Usage: consentedge <command> [options]

Commands:
  init     Scaffold PRIVACY.md with a commented example, and a workflow that runs the check
  check    Compare the code's data paths and PRIVACY.md with consentedge.lock.json; report drift
  update   Raise the revisions that must be raised; write the lock file, the route map and the
           build module

No command needs a token or reaches anything outside the repository.

Options for every command:
  --root <dir>        The project root, which holds PRIVACY.md (default: the working directory)
  -h, --help          Show this text

init:
  --app <slug>        The app's slug (default: from the directory name)
  --force             Overwrite existing files

check and update:
  --tsconfig <file>   The tsconfig.json of the app, relative to the root (default: tsconfig.json)
  --module <file>     Where consentedge.build.ts is, relative to the root (default: the one the
                      project has, else beside PRIVACY.md)

check:
  --json              Print the report as JSON
  --summary           Append a Markdown report to $GITHUB_STEP_SUMMARY; print it if unset

update:
  --check             Write nothing; fail if a revision is to be raised or a file is stale

Exit codes:
  0  success: nothing is left to do
  1  not in line: drift, a revision that must be raised, or a stale generated file
  2  wrong usage
  3  invalid: PRIVACY.md (the messages name the line), the lock file, the TypeScript project, or
     the data paths (no label, an unknown label, an input read around the SDK)
`;

type Options = NonNullable<ParseArgsConfig["options"]>;

const COMMON = {
  root: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies Options;

const PROJECT = {
  ...COMMON,
  tsconfig: { type: "string" },
  module: { type: "string" },
} as const satisfies Options;

const OPTIONS = {
  init: { ...COMMON, app: { type: "string" }, force: { type: "boolean" } },
  check: { ...PROJECT, json: { type: "boolean" }, summary: { type: "boolean" } },
  update: { ...PROJECT, check: { type: "boolean" } },
} as const satisfies Record<string, Options>;

/** The commands of the CLI. */
export const COMMANDS = ["init", "check", "update"] as const;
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
  if (command === "init") return initCommand(io, parse("init", args));
  if (command === "check") return checkCommand(io, parse("check", args));
  if (command === "update") return updateCommand(io, parse("update", args));
  throw new UsageError(`Unknown command: ${command}`);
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
