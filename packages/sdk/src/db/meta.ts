/**
 * The key-value table for sync metadata and caches.
 */
import type { Instance } from "../instance.ts";

/** Keys of the metadata table. */
export const META = {
  /** When the last complete sync with core finished. */
  reconciledAt: "reconciled_at",
  /** The policy version in force as core last reported it: `{ version, fetchedAt }`. */
  policy: "policy_in_force",
  /** The place after which the next sync starts looking for differing subjects. */
  syncCursor: "sync_cursor",
  /** Core's key set: `{ fetchedAt, jwks }`. */
  coreJwks: "core_jwks",
  /** The middleware's key set: `{ fetchedAt, jwks }`. */
  gateJwks: "gate_jwks",
  /** The site's settings as core last answered them. */
  settings: "site_settings",
  /** The number of waiting records last reported to core. */
  waitingReported: "waiting_reported",
} as const;

/** Reads one metadata value, or `undefined`. */
export async function getMeta(inst: Instance, key: string): Promise<string | undefined> {
  const row = await inst.db
    .prepare(`SELECT value FROM ${inst.t.meta} WHERE key = ?`)
    .bind(key)
    .first<{ value: string }>();
  return row?.value;
}

/** Writes one metadata value. */
export async function setMeta(inst: Instance, key: string, value: string): Promise<void> {
  await inst.db
    .prepare(
      `INSERT INTO ${inst.t.meta} (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3`,
    )
    .bind(key, value, new Date(inst.now()).toISOString())
    .run();
}
