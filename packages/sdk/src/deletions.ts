/**
 * Deletion of labelled data after a withdrawal, driven by the labels: every store says which
 * declaration its data belongs to, so the SDK knows what to delete without a callback. What the
 * SDK cannot delete itself follows from the party's holdings (protocol §7).
 */
import { computeGrant } from "@consentedge/schema";
import { dependentsOf, type Instance } from "./instance.ts";
import { subjectEvents } from "./state/events.ts";
import { flushTasks, settleHoldings } from "./tasks.ts";

/**
 * Erases what a withdrawal or an erasure of one declaration covers, for one subject: the data of
 * the declaration and of every declaration that depends on it (`dependentsOf`), in every store.
 * A store of a dependent declaration may hold values derived from the withdrawn one: a write
 * admits them, and a D1 column keeps no label per row. The dependent declaration is no longer
 * entitled either, so its data for the subject has no basis left.
 */
export async function eraseDeclaration(
  inst: Instance,
  subject: string,
  declaration: string,
): Promise<void> {
  const covered = dependentsOf(inst, declaration);
  for (const store of inst.stores) {
    for (const id of covered) {
      if (store.declarations.includes(id)) await store.erase(inst, subject, id);
    }
  }
}

/** What one run of {@link processDeletions} did. */
export interface DeletionRun {
  /** Orders carried out. */
  done: number;
  /** Orders dropped because a later consent allows the declaration again. */
  superseded: number;
  /** Orders that failed and stay pending. */
  failed: number;
  /** Holdings that need a manual step: a deletion task for core waits or was made for each. */
  tasks: number;
}

/**
 * True for the states in which the consent for a declaration has ended (protocol §7): a
 * withdrawal, or a later decline. The data labelled with the declaration is then deleted.
 */
export function hasEnded(state: string): boolean {
  return state === "withdrawn" || state === "declined";
}

/**
 * Sends the deletion tasks that wait to core. Never throws because of core: what was not
 * delivered stays for the next run, and the failure is reported through `onError`.
 */
export async function sendTasks(inst: Instance): Promise<void> {
  try {
    await flushTasks(inst);
  } catch (error) {
    inst.report("deletion", error);
  }
}

/**
 * Carries out the deletions owed where a consent ended: for each order, the data labelled with
 * the declaration is erased for the subject in every store. An order whose declaration the party
 * has allowed again since is dropped. A failed order stays pending and is tried again.
 *
 * The data of every declaration that depends on the withdrawn one goes as well
 * ({@link eraseDeclaration}). Then the party's holdings of those declarations are gone through
 * (`settleHoldings`): what the SDK deleted is dropped, and what needs a manual step becomes a
 * deletion task, which is sent to core at the end of the run.
 */
export async function processDeletions(inst: Instance): Promise<DeletionRun> {
  await inst.ready();
  const { db, t } = inst;
  const run: DeletionRun = { done: 0, superseded: 0, failed: 0, tasks: 0 };
  const { results } = await db
    .prepare(
      `SELECT subject, declaration, event FROM ${t.deletions}
       WHERE status = 'pending' ORDER BY created_at LIMIT 200`,
    )
    .all<{ subject: string; declaration: string; event: string }>();
  for (const order of results) {
    const finish = (status: string): Promise<unknown> =>
      db
        .prepare(
          `UPDATE ${t.deletions} SET status = ?, finished_at = ?
           WHERE subject = ? AND declaration = ? AND event = ?`,
        )
        .bind(
          status,
          new Date(inst.now()).toISOString(),
          order.subject,
          order.declaration,
          order.event,
        )
        .run();
    try {
      const events = await subjectEvents(inst, order.subject);
      const grant = computeGrant(events, { declaration: order.declaration, currentRevision: 0 });
      if (!hasEnded(grant.state)) {
        await finish("superseded");
        run.superseded++;
        continue;
      }
      await eraseDeclaration(inst, order.subject, order.declaration);
      const settled = await settleHoldings(
        inst,
        order.subject,
        dependentsOf(inst, order.declaration),
        { cause: "withdrawal" },
      );
      run.tasks += settled.tasks;
      await finish("done");
      run.done++;
    } catch (error) {
      run.failed++;
      inst.report("deletion", error);
      await db
        .prepare(
          `UPDATE ${t.deletions} SET attempts = attempts + 1
           WHERE subject = ? AND declaration = ? AND event = ?`,
        )
        .bind(order.subject, order.declaration, order.event)
        .run();
    }
  }
  if (run.tasks > 0) await sendTasks(inst);
  return run;
}
