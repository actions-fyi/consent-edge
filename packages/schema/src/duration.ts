/**
 * ISO 8601 durations, used for a declaration's retention and a consent's validity (protocol §3, §7).
 */
import * as v from "valibot";

const DURATION_PATTERN =
  /^P(?=\d|T\d)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** True for an ISO 8601 duration with integer components, e.g. `P90D`, `P1Y6M`, `PT12H`. */
export function isDuration(value: unknown): value is string {
  return typeof value === "string" && DURATION_PATTERN.test(value);
}

/** Valibot schema for an ISO 8601 duration. */
export const DurationSchema = v.pipe(
  v.string(),
  v.check((value: string) => isDuration(value), "Expected an ISO 8601 duration"),
);

/**
 * Length of a duration in seconds, for comparing retentions (protocol §5: "retention
 * lengthened"). A year counts as 365 days and a month as 30 days. Throws a `TypeError` if the
 * value is not a duration.
 */
export function durationSeconds(duration: string): number {
  const match = DURATION_PATTERN.exec(duration);
  if (!match) throw new TypeError(`Not an ISO 8601 duration: ${duration}`);
  const [years, months, weeks, days, hours, minutes, seconds] = match
    .slice(1)
    .map((part) => (part === undefined ? 0 : Number(part)));
  const totalDays = (years ?? 0) * 365 + (months ?? 0) * 30 + (weeks ?? 0) * 7 + (days ?? 0);
  return totalDays * 86400 + (hours ?? 0) * 3600 + (minutes ?? 0) * 60 + (seconds ?? 0);
}
