/**
 * Dates and numbers in the user's locale. Timestamps are shown in the browser's time zone.
 */

/** A timestamp as a date, e.g. "29 Nov 2026". */
export function formatDate(locale: string, timestamp: string | number): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(timestamp));
}

/** A timestamp as date and time, e.g. "29 Nov 2026, 14:05". */
export function formatDateTime(locale: string, timestamp: string | number): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(timestamp),
  );
}

/** A timestamp as a time of day, e.g. "14:05". */
export function formatTime(locale: string, timestamp: string | number): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(new Date(timestamp));
}

/** The first characters of a hash after its algorithm, enough to tell two apart. */
export function shortHash(hash: string, length = 10): string {
  const [, digest] = hash.split(":");
  return (digest ?? hash).slice(0, length);
}

/**
 * A `<input type="datetime-local">` value (local time, no zone) as a protocol timestamp; undefined
 * for an empty or unreadable value.
 */
export function localInputToTimestamp(value: string): string | undefined {
  if (value.trim() === "") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
