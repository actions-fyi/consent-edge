/**
 * Deployment settings in D1 (`settings`).
 */
import { eq } from "drizzle-orm";
import { settings } from "../schema.ts";
import type { SettingsStore } from "../store.ts";
import type { DeploymentSettings } from "../types.ts";
import type { Db } from "./db.ts";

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
  };
}
