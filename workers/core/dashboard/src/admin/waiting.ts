/**
 * The records that wait for delivery, as the overview shows them (protocol §11, "Waiting
 * records"): what core holds itself, and the latest report of the middleware and of the app of
 * each site.
 */
import type { WaitingStatus } from "./api.ts";

/** One line of the waiting table. */
export interface WaitingRow {
  key: string;
  /** `core`, or who reported: `gate` (the middleware) or `app`. */
  source: "core" | "gate" | "app";
  /** The site; null for core itself. */
  app: string | null;
  waiting: number;
  /** Since when the oldest record waits; null when nothing waits. */
  since: string | null;
  /** When the Worker counted; null for core, which counts when it is asked. */
  reportedAt: string | null;
}

/** The lines of the waiting table: core first, then the reports by site and source. */
export function waitingRows(status: WaitingStatus): WaitingRow[] {
  return [
    { key: "core", source: "core", app: null, ...status.core, reportedAt: null },
    ...status.reports.map((report): WaitingRow => ({
      key: `${report.app} ${report.source}`,
      source: report.source,
      app: report.app,
      waiting: report.waiting,
      since: report.since,
      reportedAt: report.reportedAt,
    })),
  ];
}

/** How many records wait in all, and since when the oldest of them does. */
export function waitingTotal(status: WaitingStatus): { waiting: number; since: string | null } {
  const rows = waitingRows(status);
  const oldest = rows.flatMap((row) => (row.since === null ? [] : [row.since])).toSorted()[0];
  return { waiting: rows.reduce((sum, row) => sum + row.waiting, 0), since: oldest ?? null };
}
