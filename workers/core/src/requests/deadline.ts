/**
 * The deadline of a data-subject request (legal rule R1: GDPR Art. 12(3), "within one month";
 * protocol §10: "with a deadline one month ahead").
 */
import { toTimestamp } from "@consentedge/schema";
import type { Timestamp } from "@consentedge/schema";

/**
 * One calendar month after `from`, in UTC. If the next month has no such day, the deadline is its
 * last day (31 January gives 28 or 29 February), so a deadline is never more than a month away.
 */
export function oneMonthAfter(from: number): Timestamp {
  const start = new Date(from);
  const end = new Date(from);
  end.setUTCDate(1);
  end.setUTCMonth(start.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return toTimestamp(end);
}
