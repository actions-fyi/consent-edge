/**
 * The SDK's background work in one call, for the Worker's `scheduled` handler.
 */
import { toTimestamp, type Timestamp } from "@consentedge/schema";
import { postWaiting } from "./core-client.ts";
import { getMeta, META, setMeta } from "./db/meta.ts";
import { processDeletions, sendTasks, type DeletionRun } from "./deletions.ts";
import type { Instance } from "./instance.ts";
import { waitingRecords } from "./outbox.ts";
import { processRequests } from "./requests.ts";
import { sweepRetention, type RetentionRun } from "./retention.ts";
import { sync, type SyncResult } from "./sync.ts";
import { catchUpTasks } from "./tasks.ts";
import { pruneSeen } from "./verify.ts";

/** What one maintenance run did. */
export interface MaintenanceRun {
  sync: SyncResult;
  deletions: DeletionRun;
  requests: { completed: number; open: number };
  retention: RetentionRun;
  /** Deletion tasks that were marked done at core and are closed here now. */
  tasksDone: number;
  /** Records still held for retry after the run: events and deletion tasks core has not taken. */
  waiting: number;
}

/**
 * Tells core how many records the app holds for retry (protocol §11, "Waiting records"). A
 * count of nothing is reported once, after something waited. Never throws because of core.
 */
async function reportWaiting(inst: Instance): Promise<number> {
  const { waiting, since } = await waitingRecords(inst);
  const last = await getMeta(inst, META.waitingReported);
  if (waiting === 0 && (last === undefined || last === "0")) return 0;
  try {
    await postWaiting(inst, {
      waiting,
      since: since as Timestamp | null,
      reportedAt: toTimestamp(inst.now()),
    });
    await setMeta(inst, META.waitingReported, String(waiting));
  } catch (error) {
    inst.report("sync", error);
  }
  return waiting;
}

/**
 * Runs the sync with core, the deletions owed where a consent ended, the deletion tasks, the
 * open data-subject requests and the retention sweep, and tells core how many records still
 * wait. No part stops the others: a failure is reported through `onError`.
 *
 * This is where everything that could not be delivered is offered again (protocol §11, "Waiting
 * records"): the outbox by the sync, the deletion tasks here. Nothing is given up on.
 */
export async function runMaintenance(inst: Instance): Promise<MaintenanceRun> {
  const run: MaintenanceRun = {
    sync: await sync(inst),
    deletions: { done: 0, superseded: 0, failed: 0, tasks: 0 },
    requests: { completed: 0, open: 0 },
    retention: { swept: 0, failed: 0 },
    tasksDone: 0,
    waiting: 0,
  };
  try {
    run.deletions = await processDeletions(inst);
  } catch (error) {
    inst.report("deletion", error);
  }
  await sendTasks(inst);
  try {
    run.tasksDone = await catchUpTasks(inst);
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
  try {
    run.waiting = await reportWaiting(inst);
  } catch (error) {
    inst.report("sync", error);
  }
  return run;
}
