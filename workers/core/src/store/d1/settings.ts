/**
 * Deployment settings in D1 (`settings`, `purpose_settings`).
 */
import { and, eq, sql } from "drizzle-orm";
import { purposeSettings, settings } from "../schema.ts";
import type { SettingsStore } from "../store.ts";
import type { DeploymentSettings } from "../types.ts";
import { jsonList, jsonRows, type Db } from "./db.ts";

/** The settings part of the store on D1. */
export function settingsStore(db: Db): SettingsStore {
  return {
    async getSetting<K extends keyof DeploymentSettings>(key: K) {
      const row = await db.select().from(settings).where(eq(settings.key, key)).get();
      return row ? (JSON.parse(row.value) as DeploymentSettings[K]) : null;
    },

    async putSetting(key, value, now) {
      const values = { value: JSON.stringify(value), updatedAt: now };
      await db
        .insert(settings)
        .values({ key, ...values })
        .onConflictDoUpdate({ target: settings.key, set: values })
        .run();
    },

    async enabledPurposes(purposes) {
      if (purposes.length === 0) return new Set();
      const rows = await db
        .select({ purpose: purposeSettings.purpose })
        .from(purposeSettings)
        .where(
          and(
            eq(purposeSettings.enabled, true),
            sql`${purposeSettings.purpose} IN ${jsonList(purposes)}`,
          ),
        )
        .all();
      return new Set(rows.map((row) => row.purpose));
    },

    async setPurposeEnabled(purpose, enabled, now) {
      const values = { enabled, updatedAt: now };
      await db
        .insert(purposeSettings)
        .values({ purpose, ...values })
        .onConflictDoUpdate({ target: purposeSettings.purpose, set: values })
        .run();
    },

    async initPurposeSettings(rows, now) {
      if (rows.length === 0) return;
      await db.run(sql`
        INSERT INTO purpose_settings (purpose, enabled, updated_at)
        SELECT value ->> 'purpose', value ->> 'enabled', ${now}
        FROM ${jsonRows(rows)} WHERE true
        ON CONFLICT (purpose) DO NOTHING`);
    },

    async purposeSettings(purposes) {
      if (purposes.length === 0) return [];
      return db
        .select()
        .from(purposeSettings)
        .where(sql`${purposeSettings.purpose} IN ${jsonList(purposes)}`)
        .orderBy(purposeSettings.purpose)
        .all();
    },
  };
}
