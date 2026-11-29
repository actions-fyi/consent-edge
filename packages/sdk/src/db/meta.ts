/**
 * The key-value table for sync metadata and caches.
 */
import type { Context } from "../context.ts";

/** Keys of the metadata table. */
export const META = {
  /** When the SDK's tables were created. */
  installedAt: "installed_at",
  /** When the last complete sync with core finished. */
  reconciledAt: "reconciled_at",
  /** The published manifest as core last reported it: `{ hash, publishedAt, manifest }`. */
  manifest: "published_manifest",
  /** What the deployment decides: `{ enabledPurposes, skewWindowSeconds }` as core reported it. */
  deployment: "deployment",
  /** The bucket after which the next sync starts looking for differing subjects. */
  syncCursor: "sync_cursor",
  /** Core's key set: `{ fetchedAt, jwks }`. */
  coreJwks: "core_jwks",
} as const;

/** Reads one metadata value, or `undefined`. */
export async function getMeta(ctx: Context, key: string): Promise<string | undefined> {
  const row = await ctx.db
    .prepare(`SELECT value FROM ${ctx.t.meta} WHERE key = ?`)
    .bind(key)
    .first<{ value: string }>();
  return row?.value;
}

/** Statement that writes one metadata value. */
export function setMetaStatement(ctx: Context, key: string, value: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `INSERT INTO ${ctx.t.meta} (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3`,
    )
    .bind(key, value, new Date(ctx.now()).toISOString());
}

/** Writes one metadata value. */
export async function setMeta(ctx: Context, key: string, value: string): Promise<void> {
  await setMetaStatement(ctx, key, value).run();
}
