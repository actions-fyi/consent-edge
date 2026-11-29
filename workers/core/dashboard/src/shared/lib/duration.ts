/**
 * ISO 8601 durations for people: a purpose's retention as "90 days" or "1 Jahr, 6 Monate".
 */

/** The units of a duration, largest first, as `Intl.NumberFormat` names them. */
export const DURATION_UNITS = ["year", "month", "week", "day", "hour", "minute", "second"] as const;

/** One component of a duration. */
export interface DurationPart {
  unit: (typeof DURATION_UNITS)[number];
  value: number;
}

const PATTERN =
  /^P(?=\d|T\d)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** The components of an ISO 8601 duration that are not zero; null if the text is not one. */
export function durationParts(duration: string): DurationPart[] | null {
  const match = PATTERN.exec(duration);
  if (!match) return null;
  return DURATION_UNITS.flatMap((unit, index) => {
    const value = Number(match[index + 1] ?? 0);
    return value > 0 ? [{ unit, value }] : [];
  });
}

/** A duration in words of the given locale. Text that is not a duration is returned unchanged. */
export function formatDuration(locale: string, duration: string): string {
  const parts = durationParts(duration);
  if (parts === null || parts.length === 0) return duration;
  return new Intl.ListFormat(locale, { style: "narrow", type: "unit" }).format(
    parts.map((part) =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit: part.unit,
        unitDisplay: "long",
      }).format(part.value),
    ),
  );
}
