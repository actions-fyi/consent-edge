/**
 * Everything a command touches besides the file system, injected so that tests can run commands
 * in process. There is no `fetch`: no command talks to anything outside the repository.
 */

/** The surroundings of one invocation. */
export interface CliIo {
  /** The working directory; `--root` is resolved against it. */
  cwd: string;
  /** Environment variables. */
  env: Readonly<Record<string, string | undefined>>;
  /** Writes text to standard output, as it is. */
  stdout(text: string): void;
  /** Writes text to standard error, as it is. */
  stderr(text: string): void;
}

/** The real surroundings of the process. */
export function processIo(): CliIo {
  return {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  };
}
