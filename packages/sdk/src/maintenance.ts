/**
 * The scheduled run: everything the SDK does in the background, in one call from the Worker's
 * `scheduled` handler.
 */
import type { Context } from "./context.ts";
import { processRequests } from "./requests.ts";
import { sweepRetention, type RetentionRun } from "./retention.ts";
import { sync, type SyncResult } from "./sync.ts";
import { pruneSeen } from "./verify.ts";

/** What one scheduled run did. */
export interface MaintenanceRun {
  sync: SyncResult;
  requests: { completed: number; open: number };
  retention: RetentionRun;
}

/**
 * Runs the background work in order: sync with core (outbox, hash sync, manifest, deletions after
 * withdrawals), open data-subject requests, the retention sweep, and housekeeping. Never throws:
 * each part reports its failures through `onError` and the others still run. Local work goes on
 * while core is unreachable.
 */
export async function runMaintenance(ctx: Context): Promise<MaintenanceRun> {
  const run: MaintenanceRun = {
    sync: await sync(ctx),
    requests: { completed: 0, open: 0 },
    retention: { swept: [], failed: [], unhandled: [] },
  };
  try {
    run.requests = await processRequests(ctx);
  } catch (error) {
    ctx.report("request", error);
  }
  try {
    run.retention = await sweepRetention(ctx);
  } catch (error) {
    ctx.report("retention", error);
  }
  try {
    await pruneSeen(ctx);
  } catch (error) {
    ctx.report("sync", error);
  }
  return run;
}
