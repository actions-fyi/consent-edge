/**
 * Exit codes of the `consentedge` command. Documented in the README; treat them as public.
 */
export const EXIT = {
  /** The command did what it was asked to do. */
  ok: 0,
  /**
   * The check did not pass: the declared tier is missing or below the minimum, a revision rule of
   * protocol §4 is violated, or (`build --check`) a generated file is stale.
   */
  failed: 1,
  /** Wrong usage: unknown command or option, a missing or malformed argument. */
  usage: 2,
  /** The declarations under `privacy/` are invalid. The diagnostics name file and line. */
  invalid: 3,
  /**
   * Something outside the working tree was needed and could not be had: core is unreachable or
   * refused the request, no token could be obtained, or a base manifest or git ref is unusable.
   */
  unavailable: 4,
} as const;

/** One of the exit codes in {@link EXIT}. */
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
