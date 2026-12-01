/**
 * Data-subject requests, single-use token IDs and the archive index in D1 (`requests`,
 * `seen_tokens`, `archive_segments`).
 */
import type { Hash, RequestKind, RequestStatus } from "@consentedge/schema";
import { and, asc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { archiveSegments, requests, seenTokens, writeBudgets } from "../schema.ts";
import type { ArchiveStore, RequestStore, TokenStore } from "../store.ts";
import type { ArchiveSegment, RequestRecord } from "../types.ts";
import type { Db } from "./db.ts";

function toRequest(row: typeof requests.$inferSelect): RequestRecord {
  return {
    id: row.id,
    app: row.app,
    subject: row.subject,
    kind: row.kind as RequestKind,
    declaration: row.declaration,
    status: row.status as RequestStatus,
    deadline: row.deadline,
    appRequestId: row.appRequestId,
    event: row.event as Hash | null,
    completionEvent: row.completionEvent as Hash | null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
    reportedStatus: row.reportedStatus as RequestStatus | null,
    expectedTasks: row.expectedTasks,
  };
}

/** The request part of the store on D1. */
export function requestStore(db: Db): RequestStore {
  return {
    async createRequest(request) {
      const row = await db
        .insert(requests)
        .values({ ...request, status: "pending", updatedAt: request.createdAt })
        .returning()
        .get();
      return toRequest(row);
    },

    async getRequest(id) {
      const row = await db.select().from(requests).where(eq(requests.id, id)).get();
      return row ? toRequest(row) : null;
    },

    async updateRequest(id, patch, expect) {
      const row = await db
        .update(requests)
        .set(patch)
        .where(
          and(
            eq(requests.id, id),
            expect === undefined ? undefined : inArray(requests.status, [...expect]),
          ),
        )
        .returning()
        .get();
      return row ? toRequest(row) : null;
    },

    async listRequests(filter = {}) {
      const rows = await db
        .select()
        .from(requests)
        .where(
          and(
            filter.app === undefined ? undefined : eq(requests.app, filter.app),
            filter.subject === undefined ? undefined : eq(requests.subject, filter.subject),
            filter.status === undefined ? undefined : eq(requests.status, filter.status),
            filter.open || filter.overdueAt !== undefined
              ? ne(requests.status, "completed")
              : undefined,
            filter.overdueAt === undefined ? undefined : lt(requests.deadline, filter.overdueAt),
          ),
        )
        .orderBy(asc(requests.deadline), asc(requests.id))
        .limit(filter.limit ?? 100)
        .all();
      return rows.map(toRequest);
    },
  };
}

/** Replay protection on D1. A primary key makes "seen before" exact, which a cache cannot. */
export function tokenStore(db: Db): TokenStore {
  return {
    async rememberToken(key, expiresAt) {
      const inserted = await db
        .insert(seenTokens)
        .values({ key, expiresAt })
        .onConflictDoNothing()
        .returning({ key: seenTokens.key })
        .all();
      return inserted.length > 0;
    },

    async forgetExpiredTokens(now) {
      const removed = await db
        .delete(seenTokens)
        .where(lt(seenTokens.expiresAt, now))
        .returning({ key: seenTokens.key })
        .all();
      return removed.length;
    },

    async spendWriteBudget(key, limit, expiresAt) {
      if (limit < 1) return false;
      // One statement: the count rises only while it is below the limit.
      const rows = await db.all<{ count: number }>(sql`
        INSERT INTO write_budgets (key, count, expires_at) VALUES (${key}, 1, ${expiresAt})
        ON CONFLICT (key) DO UPDATE SET count = count + 1 WHERE count < ${limit}
        RETURNING count`);
      return rows.length > 0;
    },

    async forgetExpiredBudgets(now) {
      const removed = await db
        .delete(writeBudgets)
        .where(lt(writeBudgets.expiresAt, now))
        .returning({ key: writeBudgets.key })
        .all();
      return removed.length;
    },
  };
}

/** The archive index on D1. */
export function archiveStore(db: Db): ArchiveStore {
  return {
    async listArchiveSegments() {
      const rows = await db.select().from(archiveSegments).orderBy(asc(archiveSegments.fromSeq));
      return rows as ArchiveSegment[];
    },

    async addArchiveSegment(segment) {
      await db.insert(archiveSegments).values(segment).run();
    },
  };
}
