/**
 * What becomes of a party's holdings when its data must be deleted (protocol §7, "Holdings and
 * deletion"): the SDK deletes where it can, and for every holding that needs a manual step it
 * makes a deletion task for core. Tasks rest in a table of the app's database until core has
 * taken them, so that no request path waits for core.
 */
import {
  deletionFor,
  type DeletionRule,
  DeletionTaskSchema,
  deletionTaskId,
  MAX_DELETION_TASKS_PER_BATCH,
  PROTOCOL_VERSION,
  toTimestamp,
  type DeletionTask,
  type Hash,
  type Holding,
  type SubjectId,
} from "@consentedge/schema";
import * as v from "valibot";
import { getDoneDeletionTasks, postDeletionTasks } from "./core-client.ts";
import { ConsentedgeError, CoreResponseError } from "./errors.ts";
import { dropHolding, holdingsOfSubject, type Held } from "./holdings.ts";
import type { Instance } from "./instance.ts";
import { chunks } from "./state/events.ts";
import { inForce } from "./state/policy.ts";

/** Why holdings are gone through: the consent ended, or an erasure request names the party. */
export type DeletionReason = { cause: "withdrawal" } | { cause: "erasure"; request: string };

/** What going through holdings did. */
export interface Settlement {
  /** Holdings whose data the SDK deleted, or had deleted already. They are dropped. */
  deleted: number;
  /** Holdings for which a deletion task waits, or was made now. They stay until it is done. */
  tasks: number;
  /** Holdings the user deletes with the policy's guidance. They stay. */
  guided: number;
  /** Holdings at a store the app no longer lists: the SDK cannot delete there. They stay. */
  unreachable: number;
}

/** Subjects whose done tasks are looked up at core in one run. */
const CATCH_UP_SUBJECTS = 20;
/** Most pages read for one subject in one run. */
const CATCH_UP_PAGES = 5;
/** How long a task that is done or refused is kept, for the record. */
const KEEP_FINISHED_MS = 30 * 24 * 60 * 60 * 1000;
/** Most statements in one D1 batch. */
const BATCH = 90;

/**
 * The declaration a deletion is decided by: the one of the policy version in force, else the
 * build's. `undefined` for an ID neither has.
 */
async function ruleSource(
  inst: Instance,
): Promise<(id: string) => { deletion?: readonly DeletionRule[] } | undefined> {
  const policy = await inForce(inst);
  const offered = new Map(policy.declarations.map((entry) => [entry.id, entry]));
  return (id) => offered.get(id) ?? inst.declarations.get(id);
}

async function enqueue(
  inst: Instance,
  holding: Held,
  instructions: string,
  reason: DeletionReason,
): Promise<void> {
  const task: DeletionTask = v.parse(DeletionTaskSchema, {
    v: PROTOCOL_VERSION,
    app: inst.app,
    subject: holding.subject,
    declaration: holding.declaration,
    target: holding.target,
    ref: holding.ref,
    instructions,
    cause: reason.cause,
    ...(reason.cause === "erasure" ? { request: reason.request } : {}),
    createdAt: toTimestamp(inst.now()),
  });
  // One open task per holding, cause and request: the unique index makes a second one nothing.
  await inst.db
    .prepare(
      `INSERT OR IGNORE INTO ${inst.t.tasks}
         (id, subject, declaration, target_kind, target_name, ref, cause, request, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      await deletionTaskId(task),
      task.subject,
      task.declaration,
      task.target.kind,
      task.target.name,
      task.ref,
      task.cause,
      task.request ?? "",
      JSON.stringify(task),
      task.createdAt,
    )
    .run();
}

async function settleOne(
  inst: Instance,
  holding: Holding,
  rules: Awaited<ReturnType<typeof ruleSource>>,
  reason: DeletionReason,
): Promise<keyof Settlement> {
  const decision = deletionFor(rules(holding.declaration) ?? {}, holding.target);
  if (decision.how === "user") return "guided";
  if (decision.how === "manual") {
    await enqueue(inst, holding, decision.rule?.text ?? "", reason);
    return "tasks";
  }
  const store = inst.stores.find((entry) => entry.id === holding.target.name);
  if (!store) return "unreachable";
  await store.forget(inst, holding.ref);
  await dropHolding(inst, holding);
  return "deleted";
}

/**
 * Goes through the holdings of one party after the stores were erased: all of them, or those of
 * the declarations given. `deletionFor` decides for each (protocol §3, "Deletion"):
 *
 * - `automatic`: the data is deleted, by the erasure before or by its reference now, and the
 *   holding is dropped;
 * - `manual`: a deletion task is made for core, and the holding stays until the task is done;
 * - `user`: nothing is sent; the user is shown the guidance of the policy.
 *
 * A holding at a store the app no longer lists cannot be deleted by the SDK. It stays, and the
 * failure is reported through `onError`.
 */
export async function settleHoldings(
  inst: Instance,
  subject: SubjectId,
  declarations: readonly string[] | undefined,
  reason: DeletionReason,
): Promise<Settlement> {
  const holdings = await holdingsOfSubject(inst, subject, declarations);
  const rules = await ruleSource(inst);
  const settlement: Settlement = { deleted: 0, tasks: 0, guided: 0, unreachable: 0 };
  for (const holding of holdings) settlement[await settleOne(inst, holding, rules, reason)]++;
  if (settlement.unreachable > 0) {
    inst.report(
      "deletion",
      new ConsentedgeError("Data is held at a store that the stores option no longer lists"),
    );
  }
  return settlement;
}

interface TaskRow {
  id: string;
  body: string;
}

/** What one delivery of tasks did. */
export interface TaskDelivery {
  /** Tasks core stored, or had already. */
  sent: number;
  /** Tasks core refused. They are kept as refused and reported through `onError`. */
  rejected: number;
}

/**
 * Sends every task that waits to core, oldest first. Throws when core cannot be reached;
 * whatever was not delivered stays for the next run.
 */
export async function flushTasks(inst: Instance): Promise<TaskDelivery> {
  await inst.ready();
  const { db, t } = inst;
  const delivery: TaskDelivery = { sent: 0, rejected: 0 };
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT id, body FROM ${t.tasks} WHERE status = 'pending'
         ORDER BY created_at, id LIMIT ?`,
      )
      .bind(MAX_DELETION_TASKS_PER_BATCH)
      .all<TaskRow>();
    if (results.length === 0) return delivery;
    let answer: Awaited<ReturnType<typeof postDeletionTasks>>;
    try {
      answer = await postDeletionTasks(
        inst,
        results.map((row) => JSON.parse(row.body) as DeletionTask),
      );
    } catch (error) {
      await db
        .prepare(`UPDATE ${t.tasks} SET attempts = attempts + 1 WHERE status = 'pending'`)
        .run();
      throw error;
    }
    const now = toTimestamp(inst.now());
    const statements = results.map((row, index) => {
      const result = answer.results[index];
      if (!result || result.id !== row.id) {
        throw new CoreResponseError("Core computed another ID for a deletion task", 200);
      }
      if (result.status !== "rejected") {
        delivery.sent++;
        return db.prepare(`UPDATE ${t.tasks} SET status = 'sent' WHERE id = ?`).bind(row.id);
      }
      delivery.rejected++;
      inst.report(
        "deletion",
        new ConsentedgeError(`Core refused a deletion task: ${result.reason}`),
      );
      return db
        .prepare(
          `UPDATE ${t.tasks} SET status = 'rejected', reason = ?, finished_at = ? WHERE id = ?`,
        )
        .bind(result.reason, now, row.id);
    });
    for (const batch of chunks(statements, BATCH)) await db.batch(batch);
  }
}

/**
 * A task is done: the privacy contact deleted the data at the target (protocol §7). The holding
 * the task was made from is dropped, and the task is closed.
 */
export async function finishTask(inst: Instance, done: Held & { task: Hash }): Promise<void> {
  await inst.ready();
  await dropHolding(inst, done);
  await inst.db
    .prepare(
      `UPDATE ${inst.t.tasks} SET status = 'done', finished_at = ?
       WHERE id = ? AND status IN ('pending', 'sent')`,
    )
    .bind(toTimestamp(inst.now()), done.task)
    .run();
}

/**
 * Asks core which of the tasks it took were marked done since, for the subjects that were asked
 * about longest ago, and finishes those: a lost `deletion_task.done` webhook loses time only.
 * Returns the number of tasks finished. Throws when core cannot be reached.
 */
export async function catchUpTasks(inst: Instance): Promise<number> {
  await inst.ready();
  const { db, t } = inst;
  const { results } = await db
    .prepare(
      `SELECT subject, MIN(COALESCE(checked_at, '')) AS checked FROM ${t.tasks}
       WHERE status = 'sent' GROUP BY subject ORDER BY checked, subject LIMIT ?`,
    )
    .bind(CATCH_UP_SUBJECTS)
    .all<{ subject: string }>();
  let finished = 0;
  for (const { subject } of results) {
    const open = await db
      .prepare(`SELECT id FROM ${t.tasks} WHERE status = 'sent' AND subject = ?`)
      .bind(subject)
      .all<{ id: string }>();
    const waiting = new Set(open.results.map((row) => row.id));
    let cursor: string | undefined;
    for (let page = 0; page < CATCH_UP_PAGES && waiting.size > 0; page++) {
      const answer = await getDoneDeletionTasks(inst, subject, cursor);
      for (const { id, task } of answer.tasks) {
        if (!waiting.delete(id)) continue;
        await finishTask(inst, { ...task, task: id });
        finished++;
      }
      if (answer.next === null) break;
      cursor = answer.next;
    }
    await db
      .prepare(`UPDATE ${t.tasks} SET checked_at = ? WHERE status = 'sent' AND subject = ?`)
      .bind(toTimestamp(inst.now()), subject)
      .run();
  }
  await db
    .prepare(`DELETE FROM ${t.tasks} WHERE status IN ('done', 'rejected') AND finished_at < ?`)
    .bind(toTimestamp(inst.now() - KEEP_FINISHED_MS))
    .run();
  return finished;
}

/**
 * The deletion tasks of one erasure request: how many still wait to be sent, and how many core
 * took. A task core refused is in neither.
 */
export async function requestTasks(
  inst: Instance,
  request: string,
): Promise<{ pending: number; taken: number }> {
  const row = await inst.db
    .prepare(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending,
              COALESCE(SUM(status IN ('sent', 'done')), 0) AS taken
       FROM ${inst.t.tasks} WHERE cause = 'erasure' AND request = ?`,
    )
    .bind(request)
    .first<{ pending: number; taken: number }>();
  return row ?? { pending: 0, taken: 0 };
}
