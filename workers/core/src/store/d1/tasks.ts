/**
 * Deletion tasks and records that wait for delivery, in D1 (`deletion_tasks`,
 * `waiting_messages`, `waiting_reports`; protocol §7, "Holdings and deletion"; §11, "Waiting
 * records").
 */
import type {
  DeletionTask,
  DeletionTaskStatus,
  Hash,
  WaitingSource,
} from "@consentedge/schema";
import { and, asc, eq, gt, lte, or, sql } from "drizzle-orm";
import { deletionTasks, waitingMessages, waitingReports } from "../schema.ts";
import type { DeletionTaskStore, WaitingStore } from "../store.ts";
import type {
  DeletionTaskCount,
  DeletionTaskRecord,
  WaitingMessage,
  WaitingReportRecord,
} from "../types.ts";
import { jsonList, type Db } from "./db.ts";

function toTask(row: typeof deletionTasks.$inferSelect): DeletionTaskRecord {
  return {
    id: row.id as Hash,
    task: JSON.parse(row.task) as DeletionTask,
    status: row.status as DeletionTaskStatus,
    doneAt: row.doneAt,
    receivedAt: row.receivedAt,
    doneBy: row.doneBy,
  };
}

interface CountRow {
  request: string | null;
  total: number;
  open: number;
  oldest_open: string | null;
}

function toCount(row: CountRow | undefined): DeletionTaskCount {
  return { total: row?.total ?? 0, open: row?.open ?? 0, oldestOpen: row?.oldest_open ?? null };
}

const COUNT_COLUMNS = sql`
  COUNT(*) AS total,
  COALESCE(SUM(status = 'open'), 0) AS open,
  MIN(CASE WHEN status = 'open' THEN created_at END) AS oldest_open`;

/** Most deletion tasks one listing returns unless the filter says otherwise. */
const DEFAULT_TASK_LIMIT = 500;

/** The deletion task part of the store on D1. */
export function deletionTaskStore(db: Db): DeletionTaskStore {
  return {
    async addDeletionTasks(app, tasks, receivedAt) {
      const outcomes: ("stored" | "duplicate")[] = [];
      const seen = new Set<string>();
      for (const { id, task } of tasks) {
        // The same task twice in one request is stored once.
        if (seen.has(id)) {
          outcomes.push("duplicate");
          continue;
        }
        seen.add(id);
        const inserted = await db
          .insert(deletionTasks)
          .values({
            id,
            app,
            subject: task.subject,
            declaration: task.declaration,
            request: task.request ?? null,
            task: JSON.stringify(task),
            status: "open",
            createdAt: task.createdAt,
            receivedAt,
          })
          .onConflictDoNothing()
          .returning({ id: deletionTasks.id })
          .all();
        outcomes.push(inserted.length > 0 ? "stored" : "duplicate");
      }
      return outcomes;
    },

    async getDeletionTask(id) {
      const row = await db.select().from(deletionTasks).where(eq(deletionTasks.id, id)).get();
      return row ? toTask(row) : null;
    },

    async listDeletionTasks(filter = {}) {
      const { after } = filter;
      const rows = await db
        .select()
        .from(deletionTasks)
        .where(
          and(
            filter.app === undefined ? undefined : eq(deletionTasks.app, filter.app),
            filter.status === undefined ? undefined : eq(deletionTasks.status, filter.status),
            filter.subject === undefined ? undefined : eq(deletionTasks.subject, filter.subject),
            filter.request === undefined ? undefined : eq(deletionTasks.request, filter.request),
            after === undefined
              ? undefined
              : or(
                  gt(deletionTasks.createdAt, after.createdAt),
                  and(eq(deletionTasks.createdAt, after.createdAt), gt(deletionTasks.id, after.id)),
                ),
          ),
        )
        .orderBy(asc(deletionTasks.createdAt), asc(deletionTasks.id))
        .limit(filter.limit ?? DEFAULT_TASK_LIMIT)
        .all();
      return rows.map(toTask);
    },

    async markDeletionTaskDone(id, at, by) {
      const row = await db
        .update(deletionTasks)
        .set({ status: "done", doneAt: at, doneBy: by })
        .where(and(eq(deletionTasks.id, id), eq(deletionTasks.status, "open")))
        .returning()
        .get();
      return row ? toTask(row) : null;
    },

    async countDeletionTasks(filter = {}) {
      const row = await db.get<CountRow>(sql`
        SELECT NULL AS request, ${COUNT_COLUMNS} FROM deletion_tasks
        WHERE (${filter.app ?? null} IS NULL OR app = ${filter.app ?? null})
          AND (${filter.request ?? null} IS NULL OR request = ${filter.request ?? null})`);
      return toCount(row);
    },

    async countDeletionTasksOf(requests) {
      if (requests.length === 0) return new Map<string, DeletionTaskCount>();
      const rows = await db.all<CountRow>(sql`
        SELECT request, ${COUNT_COLUMNS} FROM deletion_tasks
        WHERE request IN ${jsonList(requests)} GROUP BY request`);
      return new Map(
        rows.flatMap((row) => (row.request === null ? [] : [[row.request, toCount(row)] as const])),
      );
    },
  };
}

function toReport(row: typeof waitingReports.$inferSelect): WaitingReportRecord {
  return {
    app: row.app,
    source: row.source as WaitingSource,
    waiting: row.waiting,
    since: row.since,
    reportedAt: row.reportedAt,
    receivedAt: row.receivedAt,
  };
}

/** The waiting part of the store on D1. */
export function waitingStore(db: Db): WaitingStore {
  return {
    async holdMessage(message) {
      await db
        .insert(waitingMessages)
        .values({
          id: message.id,
          kind: message.kind,
          app: message.app,
          body: JSON.stringify(message.body),
          since: message.since,
          attempts: 0,
          nextTryAt: message.nextTryAt,
        })
        .onConflictDoNothing()
        .run();
    },

    async dueMessages(now, limit) {
      const rows = await db
        .select()
        .from(waitingMessages)
        .where(lte(waitingMessages.nextTryAt, now))
        .orderBy(asc(waitingMessages.since), asc(waitingMessages.id))
        .limit(limit)
        .all();
      return rows.map(
        (row): WaitingMessage => ({
          id: row.id,
          kind: row.kind,
          app: row.app,
          body: JSON.parse(row.body) as unknown,
          since: row.since,
          attempts: row.attempts,
          nextTryAt: row.nextTryAt,
        }),
      );
    },

    async releaseMessage(id) {
      await db.delete(waitingMessages).where(eq(waitingMessages.id, id)).run();
    },

    async deferMessage(id, nextTryAt) {
      await db
        .update(waitingMessages)
        .set({ attempts: sql`${waitingMessages.attempts} + 1`, nextTryAt })
        .where(eq(waitingMessages.id, id))
        .run();
    },

    async countMessages() {
      const row = await db.get<{ waiting: number; since: string | null }>(
        sql`SELECT COUNT(*) AS waiting, MIN(since) AS since FROM waiting_messages`,
      );
      return { waiting: row?.waiting ?? 0, since: row?.since ?? null };
    },

    async putWaitingReport(report) {
      const values = {
        waiting: report.waiting,
        since: report.since,
        reportedAt: report.reportedAt,
        receivedAt: report.receivedAt,
      };
      // One statement: a report counted before the one core holds changes nothing.
      await db
        .insert(waitingReports)
        .values({ app: report.app, source: report.source, ...values })
        .onConflictDoUpdate({
          target: [waitingReports.app, waitingReports.source],
          set: values,
          setWhere: lte(waitingReports.reportedAt, report.reportedAt),
        })
        .run();
      const row = await db
        .select()
        .from(waitingReports)
        .where(and(eq(waitingReports.app, report.app), eq(waitingReports.source, report.source)))
        .get();
      return row ? toReport(row) : report;
    },

    async listWaitingReports(app) {
      const rows = await db
        .select()
        .from(waitingReports)
        .where(app === undefined ? undefined : eq(waitingReports.app, app))
        .orderBy(asc(waitingReports.app), asc(waitingReports.source))
        .all();
      return rows.map(toReport);
    },
  };
}
