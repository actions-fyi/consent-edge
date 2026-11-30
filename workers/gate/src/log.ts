/**
 * The middleware's own log lines. A line names an event and a code and nothing else: no URL, no
 * query string, no header, no cookie, no subject, no IP address, no user agent.
 */

/** The fields a log line may carry besides its event. All are codes or counts. */
export interface LogFields {
  /** A short code: a problem code, an error class, a status family. */
  code?: string;
  /** An HTTP status. */
  status?: number;
  /** How many things the line is about. */
  count?: number;
  /** Which kind of thing, e.g. a message kind of the outbox. */
  kind?: string;
}

/** Writes one structured log line. */
export function log(event: string, fields: LogFields = {}): void {
  // oxlint-disable-next-line no-console
  console.log(JSON.stringify({ event, ...fields }));
}

/** A code for an error that is safe to log: its `code` if it has one, otherwise its class. */
export function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-z_]{1,40}$/.test(code)) return code;
    if (error instanceof Error) return error.name;
  }
  return "error";
}
