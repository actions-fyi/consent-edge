/**
 * The SDK's own schema in the app's D1 database, applied idempotently at first use.
 *
 * To change the schema, append a migration. Never edit one that has been released: deployed apps
 * have already applied it.
 */
import type { Tables } from "./tables.ts";

/** One migration: the statements that take the schema from version `n - 1` to `n`. */
type Migration = (t: Tables) => string[];

const MIGRATIONS: readonly Migration[] = [
  (t) => [
    // The app's copy of its parties' events (protocol §7). `body` is the stored event as JSON.
    `CREATE TABLE IF NOT EXISTS ${t.events} (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      body TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.events}_subject ON ${t.events} (subject, occurred_at)`,
    // Sync digests (protocol §9): per subject and per bucket.
    `CREATE TABLE IF NOT EXISTS ${t.digests} (
      subject TEXT PRIMARY KEY,
      bucket INTEGER NOT NULL,
      digest TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.digests}_bucket ON ${t.digests} (bucket)`,
    `CREATE TABLE IF NOT EXISTS ${t.buckets} (n INTEGER PRIMARY KEY, digest TEXT NOT NULL)`,
    // Subjects whose digest is out of date. `seq` rises with every further write.
    `CREATE TABLE IF NOT EXISTS ${t.dirty} (subject TEXT PRIMARY KEY, seq INTEGER NOT NULL DEFAULT 0)`,
    // Events still to be sent to core. `rejected` rows are kept so they are not sent again.
    `CREATE TABLE IF NOT EXISTS ${t.outbox} (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reason TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      retry_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.outbox}_status ON ${t.outbox} (status, created_at)`,
    // Sync metadata and caches: policy version in force, key sets, last reconciliation.
    `CREATE TABLE IF NOT EXISTS ${t.meta} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    // Deletions of labelled data owed after a withdrawal.
    `CREATE TABLE IF NOT EXISTS ${t.deletions} (
      subject TEXT NOT NULL,
      declaration TEXT NOT NULL,
      event TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      PRIMARY KEY (subject, declaration, event)
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.deletions}_status ON ${t.deletions} (status, created_at)`,
    // Data-subject requests the app fulfils (protocol §11).
    `CREATE TABLE IF NOT EXISTS ${t.requests} (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      declaration TEXT,
      deadline TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      download_url TEXT,
      download_expires_at TEXT,
      reported_status TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.requests}_status ON ${t.requests} (status, updated_at)`,
    // Replay protection: signature IDs and webhook IDs already handled.
    `CREATE TABLE IF NOT EXISTS ${t.seen} (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    )`,
  ],
  (t) => [
    // Where labelled data of a party went (protocol §7, "Holdings and deletion"): one row per
    // owner, declaration, target and reference. Never the value.
    `CREATE TABLE IF NOT EXISTS ${t.holdings} (
      subject TEXT NOT NULL,
      declaration TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_name TEXT NOT NULL,
      ref TEXT NOT NULL,
      held_at TEXT NOT NULL,
      PRIMARY KEY (subject, declaration, target_kind, target_name, ref)
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.holdings}_target
       ON ${t.holdings} (target_kind, target_name, ref)`,
    // Deletion tasks on their way to core, and those core holds until the privacy contact is
    // done. `id` is the task's ID; `body` is the task as JSON. `request` is empty for a
    // withdrawal.
    `CREATE TABLE IF NOT EXISTS ${t.tasks} (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      declaration TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_name TEXT NOT NULL,
      ref TEXT NOT NULL,
      cause TEXT NOT NULL,
      request TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reason TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      checked_at TEXT,
      finished_at TEXT
    )`,
    // One open task per holding, cause and request: making it again changes nothing.
    `CREATE UNIQUE INDEX IF NOT EXISTS ${t.tasks}_open
       ON ${t.tasks} (subject, declaration, target_kind, target_name, ref, cause, request)
       WHERE status IN ('pending', 'sent')`,
    `CREATE INDEX IF NOT EXISTS ${t.tasks}_status ON ${t.tasks} (status, created_at)`,
    // The number of deletion tasks an erasure made, as reported to core.
    `ALTER TABLE ${t.requests} ADD COLUMN tasks INTEGER`,
  ],
];

/** The schema version this build of the SDK needs. */
export const SCHEMA_VERSION = MIGRATIONS.length;

function oneLine(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

async function appliedVersion(db: D1Database, t: Tables): Promise<number> {
  const row = await db
    .prepare(`SELECT MAX(version) AS version FROM ${t.migrations}`)
    .first<{ version: number | null }>();
  return row?.version ?? 0;
}

/**
 * Brings the SDK's tables to {@link SCHEMA_VERSION}. Safe to call on every start and from several
 * isolates at once: each migration runs in one batch (a transaction) together with its version
 * row. If another isolate applied a migration first, the batch here either changes nothing
 * (`IF NOT EXISTS`) or fails as a whole (`ALTER TABLE`); the migration is then found applied and
 * the failure is not one.
 */
export async function migrate(db: D1Database, t: Tables, now: number): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${t.migrations} (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`,
    )
    .run();
  const appliedAt = new Date(now).toISOString();
  for (let version = (await appliedVersion(db, t)) + 1; version <= SCHEMA_VERSION; version++) {
    const statements = MIGRATIONS[version - 1]?.(t) ?? [];
    try {
      await db.batch([
        ...statements.map((sql) => db.prepare(oneLine(sql))),
        db
          .prepare(`INSERT OR IGNORE INTO ${t.migrations} (version, applied_at) VALUES (?, ?)`)
          .bind(version, appliedAt),
      ]);
    } catch (error) {
      if ((await appliedVersion(db, t)) < version) throw error;
    }
  }
}
