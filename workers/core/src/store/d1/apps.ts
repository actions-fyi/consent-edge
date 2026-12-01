/**
 * Apps in D1 (architecture: `apps`).
 */
import type { CspMode } from "@consentedge/schema";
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
    gateOrigin: row.gateOrigin,
    validity: row.validity,
    askAgainLead: row.askAgainLead,
    cspMode: row.cspMode as CspMode,
    regionRules: row.regionRules === null ? null : (JSON.parse(row.regionRules) as string[]),
    variables: JSON.parse(row.variables) as Record<string, string>,
    privacyContact: row.privacyContact,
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
        gateOrigin: app.gateOrigin ?? null,
        validity: app.validity ?? "P1Y",
        askAgainLead: app.askAgainLead ?? "P90D",
        cspMode: app.cspMode ?? "report-only",
        regionRules:
          app.regionRules === undefined || app.regionRules === null
            ? null
            : JSON.stringify(app.regionRules),
        variables: JSON.stringify(app.variables ?? {}),
        privacyContact: app.privacyContact ?? null,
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
            OR EXISTS (SELECT 1 FROM policies WHERE app = ${id})
            OR EXISTS (SELECT 1 FROM deletion_tasks WHERE app = ${id}) AS found`);
      return row?.found === 1;
    },
  };
}
