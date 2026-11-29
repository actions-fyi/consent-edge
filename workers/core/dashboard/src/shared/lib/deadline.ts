/**
 * Deadlines of data-subject requests (one month from filing): how many days are left and how
 * urgently a request should be shown.
 */

const DAY_MS = 86_400_000;

/** Days from `now` to the deadline, rounded up; negative once it has passed. */
export function daysUntil(deadline: string, now: number): number {
  return Math.ceil((Date.parse(deadline) - now) / DAY_MS);
}

/** Whole days since the deadline passed; at least 1 once it has. 0 before the deadline. */
export function daysOverdue(deadline: string, now: number): number {
  const elapsed = now - Date.parse(deadline);
  return elapsed <= 0 ? 0 : Math.max(1, Math.floor(elapsed / DAY_MS));
}

/** How a request's deadline should look. */
export type DeadlineTone = "done" | "overdue" | "soon" | "open";

/** A request is shown as due soon in its last seven days. */
export const SOON_DAYS = 7;

/** The tone of a request: done, overdue, due within {@link SOON_DAYS} days, or open. */
export function deadlineTone(
  request: { status: string; deadline: string; overdue?: boolean },
  now: number,
): DeadlineTone {
  if (request.status === "completed") return "done";
  const days = daysUntil(request.deadline, now);
  if (request.overdue === true || days < 0 || Date.parse(request.deadline) < now) return "overdue";
  return days <= SOON_DAYS ? "soon" : "open";
}
