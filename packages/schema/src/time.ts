/**
 * Timestamps: RFC 3339, UTC, millisecond precision (protocol §1).
 */
import * as v from "valibot";

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * True for exactly the form `YYYY-MM-DDTHH:mm:ss.sssZ` naming a real instant. This is the form
 * `Date.prototype.toISOString` produces, so string order equals time order.
 */
export function isTimestamp(value: unknown): value is Timestamp {
  if (typeof value !== "string" || !TIMESTAMP_PATTERN.test(value)) return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === value;
}

/** Valibot schema for a protocol timestamp (protocol §1). */
export const TimestampSchema = v.pipe(
  v.string(),
  v.check(
    (value: string) => isTimestamp(value),
    "Expected an RFC 3339 UTC timestamp with milliseconds, e.g. 2026-11-28T17:00:00.000Z",
  ),
);

/** An RFC 3339 UTC timestamp with millisecond precision, e.g. `2026-11-28T17:00:00.000Z`. */
export type Timestamp = string;

/** Formats a date or epoch milliseconds as a protocol timestamp. */
export function toTimestamp(date: Date | number): Timestamp {
  return new Date(date).toISOString();
}

/** Epoch milliseconds of a protocol timestamp. Throws a `TypeError` if it is not well-formed. */
export function timestampMs(timestamp: Timestamp): number {
  if (!isTimestamp(timestamp)) throw new TypeError(`Not a protocol timestamp: ${timestamp}`);
  return Date.parse(timestamp);
}
