/**
 * The SDK's background work in one call, for the Worker's `scheduled` handler.
 */
import { processDeletions, type DeletionRun } from "./deletions.ts";
import type { Instance } from "./instance.ts";
import { processRequests } from "./requests.ts";
import { sweepRetention, type RetentionRun } from "./retention.ts";
import { sync, type SyncResult } from "./sync.ts";
import { pruneSeen } from "./verify.ts";

/** What one maintenance run did. */
export interface MaintenanceRun {
  sync: SyncResult;
  deletions: DeletionRun;
  requests: { completed: number; open: number };
  retention: RetentionRun;
}

/**
 * Runs the sync with core, the deletions owed after withdrawals, the open data-subject requests
 * and the retention sweep. No part stops the others: a failure is reported through `onError`.
 */
export async function runMaintenance(inst: Instance): Promise<MaintenanceRun> {
  const run: MaintenanceRun = {
    sync: await sync(inst),
    deletions: { done: 0, superseded: 0, failed: 0 },
    requests: { completed: 0, open: 0 },
    retention: { swept: 0, failed: 0 },
  };
  try {
    run.deletions = await processDeletions(inst);
  } catch (error) {
    inst.report("deletion", error);
  }
  try {
    run.requests = await processRequests(inst);
  } catch (error) {
    inst.report("request", error);
  }
  run.retention = await sweepRetention(inst);
  try {
    await pruneSeen(inst);
  } catch (error) {
    inst.report("sync", error);
  }
  return run;
}
