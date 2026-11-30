/**
 * Exit codes of the `consentedge` command. Documented in the README; treat them as public.
 */
export const EXIT = {
  /** The command did what it was asked to do, and nothing is left to do. */
  ok: 0,
  /**
   * The repository is not in line: the data paths drifted from the declarations (protocol §13),
   * a revision must be raised, or the lock file, the route map or the build module is stale.
   */
  failed: 1,
  /** Wrong usage: unknown command or option, a missing or malformed argument. */
  usage: 2,
  /**
   * Something is invalid and has to be repaired before anything can be compared: `PRIVACY.md`,
   * the lock file, the TypeScript project, or the data-path graph (a path without a label, a
   * label that names no declaration, an input read around the SDK).
   */
  invalid: 3,
} as const;

/** One of the exit codes in {@link EXIT}. */
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
