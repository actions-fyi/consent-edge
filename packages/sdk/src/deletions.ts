/**
 * Deletion of labelled data after a withdrawal, driven by the labels: every store says which
 * declaration its data belongs to, so the SDK knows what to delete without a callback.
 */
import { computeGrant } from "@consentedge/schema";
import { dependentsOf, type Instance } from "./instance.ts";
import { subjectEvents } from "./state/events.ts";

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
}

/**
 * Carries out the deletions owed after withdrawals: for each order, the data labelled with the
 * withdrawn declaration is erased for the subject in every store. An order whose declaration the
 * party has allowed again since is dropped. A failed order stays pending and is tried again.
 *
 * The data of every declaration that depends on the withdrawn one goes as well
 * ({@link eraseDeclaration}).
 */
export async function processDeletions(inst: Instance): Promise<DeletionRun> {
  await inst.ready();
  const { db, t } = inst;
  const run: DeletionRun = { done: 0, superseded: 0, failed: 0 };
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
      if (grant.state !== "withdrawn") {
        await finish("superseded");
        run.superseded++;
        continue;
      }
      await eraseDeclaration(inst, order.subject, order.declaration);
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
  return run;
}
