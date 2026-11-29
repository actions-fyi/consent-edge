/**
 * Apps in D1 (architecture: `apps`).
 */
import type { CiTrustRule } from "@consentedge/schema";
import { asc, eq, sql } from "drizzle-orm";
import { apps } from "../schema.ts";
import type { AppStore } from "../store.ts";
import type { AppRecord } from "../types.ts";
import type { Db } from "./db.ts";

function toRecord(row: typeof apps.$inferSelect): AppRecord {
  return {
    id: row.id,
    jwksUrl: row.jwksUrl,
    baseUrl: row.baseUrl,
    ciTrust: JSON.parse(row.ciTrust) as CiTrustRule[],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The app part of the store on D1. */
export function appStore(db: Db): AppStore {
  return {
    async getApp(id) {
      const row = await db.select().from(apps).where(eq(apps.id, id)).get();
      return row ? toRecord(row) : null;
    },

    async listApps() {
      const rows = await db.select().from(apps).orderBy(asc(apps.id)).all();
      return rows.map(toRecord);
    },

    async putApp(app, now) {
      const values = {
        jwksUrl: app.jwksUrl,
        baseUrl: app.baseUrl ?? null,
        ciTrust: JSON.stringify(app.ciTrust ?? []),
        updatedAt: now,
      };
      const row = await db
        .insert(apps)
        .values({ id: app.id, createdAt: now, ...values })
        .onConflictDoUpdate({ target: apps.id, set: values })
        .returning()
        .get();
      return toRecord(row);
    },

    async deleteApp(id) {
      const removed = await db.delete(apps).where(eq(apps.id, id)).returning({ id: apps.id }).all();
      return removed.length > 0;
    },

    async appHasRecords(id) {
      const row = await db.get<{ found: number }>(sql`
        SELECT EXISTS (SELECT 1 FROM events WHERE app = ${id})
            OR EXISTS (SELECT 1 FROM requests WHERE app = ${id})
            OR EXISTS (SELECT 1 FROM manifests WHERE app = ${id}) AS found`);
      return row?.found === 1;
    },
  };
}
