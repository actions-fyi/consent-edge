/**
 * Errors that end a command, each with the exit code it maps to.
 */
import { EXIT, type ExitCode } from "./exit-codes.ts";

/** An error the command line reports as one line and turns into an exit code. */
export class CliError extends Error {
  readonly exitCode: ExitCode;

  constructor(message: string, exitCode: ExitCode) {
    super(message);
    this.name = new.target.name;
    this.exitCode = exitCode;
  }
}

/** Wrong usage: an unknown option, a missing argument (exit code 2). */
export class UsageError extends CliError {
  constructor(message: string) {
    super(message, EXIT.usage);
  }
}

/** Core, the token endpoint, a base manifest or git could not deliver (exit code 4). */
export class UnavailableError extends CliError {
  constructor(message: string) {
    super(message, EXIT.unavailable);
  }
}
