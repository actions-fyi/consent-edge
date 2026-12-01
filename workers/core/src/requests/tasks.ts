/**
 * Deletion tasks (protocol §7, "Holdings and deletion"; §11): the manual steps a withdrawal or
 * an erasure leaves. The app sends them, the privacy contact marks them done in the admin
 * dashboard, and core tells the app, which then drops the holding. An erasure request is
 * complete only when all its tasks are done.
 */
import { deletionTaskId, subjectApp, toTimestamp } from "@consentedge/schema";
import type { DeletionTask, DeletionTaskResult, StoredDeletionTask } from "@consentedge/schema";
import type { RecordContext } from "../events/core-events.ts";
import type { DeletionTaskRecord } from "../store/index.ts";
import { enqueueNotification, enqueueWebhook } from "../webhooks/messages.ts";
import { settleErasure } from "./service.ts";

/** A task as the protocol answers it: without what only the admin dashboard shows. */
export function storedTask(record: DeletionTaskRecord): StoredDeletionTask {
  return { id: record.id, task: record.task, status: record.status, doneAt: record.doneAt };
}

/** Why a well-formed task of the calling app is not stored, or null if it is. */
async function rejection(
  context: Pick<RecordContext, "store">,
  app: string,
  task: DeletionTask,
): Promise<"foreign_app" | "unknown_request" | null> {
  const owner = subjectApp(task.subject);
  if (task.app !== app || (owner !== undefined && owner !== app)) return "foreign_app";
  if (task.request === undefined) return null;
  const request = await context.store.getRequest(task.request);
  const known =
    request !== null &&
    request.app === app &&
    request.kind === "erasure" &&
    request.subject === task.subject;
  return known ? null : "unknown_request";
}

/**
 * Takes the deletion tasks an app sends: one result per task, in request order. A task of
 * another app, or of an erasure request core does not know for the task's subject, is rejected;
 * the others are stored by their ID, so a task sent again is a `duplicate`. New tasks are
 * announced to the notifiers, and the erasure requests they belong to are looked at again: the
 * app may have reported completion before its tasks arrived.
 */
export async function takeDeletionTasks(
  context: RecordContext,
  app: string,
  tasks: readonly DeletionTask[],
): Promise<DeletionTaskResult[]> {
  const checked = await Promise.all(
    tasks.map(async (task) => ({
      id: await deletionTaskId(task),
      task,
      reason: await rejection(context, app, task),
    })),
  );
  const accepted = checked.filter((entry) => entry.reason === null);
  const outcomes = await context.store.addDeletionTasks(
    app,
    accepted.map(({ id, task }) => ({ id, task })),
    toTimestamp(context.now),
  );
  const outcomeOf = new Map(
    accepted.map((entry, index) => [entry, outcomes[index] ?? "duplicate"]),
  );
  const results = checked.map((entry): DeletionTaskResult => {
    if (entry.reason !== null) return { id: entry.id, status: "rejected", reason: entry.reason };
    return { id: entry.id, status: outcomeOf.get(entry) ?? "duplicate" };
  });
  const stored = accepted.filter((entry) => outcomeOf.get(entry) === "stored");
  if (stored.length > 0) {
    try {
      await enqueueNotification(
        context.queue,
        { type: "deletion_tasks.created", app, tasks: stored.length },
        context.origin,
      );
    } catch {
      // The tasks are stored and listed in the admin dashboard; only the notice is lost.
    }
  }
  const requests = new Set(accepted.flatMap(({ task }) => task.request ?? []));
  for (const id of requests) {
    const request = await context.store.getRequest(id);
    if (request) await settleErasure(context, request);
  }
  return results;
}

/**
 * Marks a task of the app done, by the privacy contact `by`. The first time it enqueues the
 * `deletion_task.done` webhook, so that the app drops the holding, and looks at the task's
 * erasure request again: it completes when this was its last open task. Doing it again changes
 * nothing. Returns null if the app has no such task.
 */
export async function completeDeletionTask(
  context: RecordContext,
  app: string,
  id: string,
  by: string,
): Promise<DeletionTaskRecord | null> {
  const existing = await context.store.getDeletionTask(id);
  if (!existing || existing.task.app !== app) return null;
  const doneAt = toTimestamp(context.now);
  const done = await context.store.markDeletionTaskDone(id, doneAt, by);
  if (!done) return (await context.store.getDeletionTask(id)) ?? existing;
  const { task } = done;
  await enqueueWebhook(
    context.queue,
    app,
    {
      type: "deletion_task.done",
      task: done.id,
      subject: task.subject,
      declaration: task.declaration,
      target: task.target,
      ref: task.ref,
      doneAt,
    },
    context.origin,
  );
  if (task.request !== undefined) {
    const request = await context.store.getRequest(task.request);
    if (request) await settleErasure(context, request);
  }
  return done;
}
