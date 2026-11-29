/**
 * Logs as a sink: labelled values print as `[labelled]`.
 *
 * A log line is an event name and fields. The private field already keeps a labelled value out
 * of `JSON.stringify`; this sink exists so that application code has one place to log through.
 */
import { FlowError } from "./errors.ts";
import type { AnyLabelled } from "./labelled.ts";

/** What a log field may be. Strings are meant for identifiers, not for free text. */
export type LogValue =
  | AnyLabelled
  | string
  | number
  | boolean
  | null
  | readonly LogValue[]
  | { readonly [key: string]: LogValue };

const EVENT = /^[a-z0-9][a-z0-9._-]*$/;

/** The log line for an event: one JSON object. Labelled values appear as `"[labelled]"`. */
export function logLine(event: string, fields: Readonly<Record<string, LogValue>> = {}): string {
  if (!EVENT.test(event)) {
    throw new FlowError("definition_invalid", "A log event is a lowercase name, not free text");
  }
  return JSON.stringify({ ...fields, event });
}

/** Writes one log line. */
export function log(event: string, fields?: Readonly<Record<string, LogValue>>): void {
  // oxlint-disable-next-line no-console -- this is the log sink
  console.log(logLine(event, fields));
}
