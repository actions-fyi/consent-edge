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
    // The app's copy of the events (protocol §6). `body` is the stored event as JSON.
    `CREATE TABLE IF NOT EXISTS ${t.events} (
      id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      type TEXT NOT NULL,
      purpose TEXT,
      document TEXT,
      occurred_at TEXT NOT NULL,
      body TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.events}_subject ON ${t.events} (subject, type, purpose)`,
    // Current state per subject and purpose. `granted` rows carry the revision they are for.
    `CREATE TABLE IF NOT EXISTS ${t.grants} (
      subject TEXT NOT NULL,
      purpose TEXT NOT NULL,
      state TEXT NOT NULL,
      revision INTEGER NOT NULL,
      event TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      PRIMARY KEY (subject, purpose)
    )`,
    // Sync digests (protocol §7): per subject and per bucket.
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
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.outbox}_status ON ${t.outbox} (status, created_at)`,
    // Sync metadata and caches: published manifest, core's key set, last reconciliation.
    `CREATE TABLE IF NOT EXISTS ${t.meta} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    // Published policy versions as announced by core, per document, locale and region.
    `CREATE TABLE IF NOT EXISTS ${t.documents} (
      document TEXT NOT NULL,
      locale TEXT NOT NULL,
      region TEXT NOT NULL,
      policy TEXT NOT NULL,
      revision INTEGER NOT NULL,
      manifest TEXT NOT NULL,
      effective_at TEXT NOT NULL,
      PRIMARY KEY (document, locale, region)
    )`,
    // Deletions owed after a withdrawal or objection (legal mapping C6).
    `CREATE TABLE IF NOT EXISTS ${t.deletions} (
      subject TEXT NOT NULL,
      purpose TEXT NOT NULL,
      event TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      PRIMARY KEY (subject, purpose, event)
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.deletions}_status ON ${t.deletions} (status, created_at)`,
    // Data-subject requests the app fulfils (protocol §10).
    `CREATE TABLE IF NOT EXISTS ${t.requests} (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      purpose TEXT,
      deadline TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      download_url TEXT,
      download_expires_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS ${t.requests}_status ON ${t.requests} (status, updated_at)`,
    // Replay protection: signature IDs and webhook IDs already handled.
    `CREATE TABLE IF NOT EXISTS ${t.seen} (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    )`,
    // New optional purposes a subject has been told about.
    `CREATE TABLE IF NOT EXISTS ${t.announced} (
      subject TEXT NOT NULL,
      purpose TEXT NOT NULL,
      revision INTEGER NOT NULL,
      announced_at TEXT NOT NULL,
      PRIMARY KEY (subject, purpose)
    )`,
  ],
  (t) => [
    // The status last reported to core for a request (`POST /v1/requests/{id}/status`).
    `ALTER TABLE ${t.requests} ADD COLUMN reported_status TEXT`,
  ],
  (t) => [
    // One row per subject: the number of writes that changed its grants. A write inserts the
    // next number, so two writers that read the same state cannot both commit (the primary key
    // refuses the second), and the loser computes again from what the winner wrote.
    `CREATE TABLE IF NOT EXISTS ${t.versions} (
      subject TEXT NOT NULL,
      version INTEGER NOT NULL,
      PRIMARY KEY (subject, version)
    )`,
    // When an event core refused for a reason that may pass is offered again.
    `ALTER TABLE ${t.outbox} ADD COLUMN retry_at TEXT`,
    // What a notice prompt depends on (protocol §4): the tier of the version in force and the
    // moment from which a subject must have seen the document.
    `ALTER TABLE ${t.documents} ADD COLUMN tier TEXT`,
    `ALTER TABLE ${t.documents} ADD COLUMN notice_from TEXT`,
    // Every policy version the app ever learned of, to tell when the one a subject saw took
    // effect.
    `CREATE TABLE IF NOT EXISTS ${t.policies} (
      policy TEXT PRIMARY KEY,
      document TEXT NOT NULL,
      effective_at TEXT NOT NULL
    )`,
    `INSERT OR IGNORE INTO ${t.policies} (policy, document, effective_at)
       SELECT policy, document, effective_at FROM ${t.documents}`,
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
        // The reconciliation limit counts from here until the first completed sync.
        db
          .prepare(`INSERT OR IGNORE INTO ${t.meta} (key, value, updated_at) VALUES (?, ?, ?)`)
          .bind("installed_at", appliedAt, appliedAt),
      ]);
    } catch (error) {
      if ((await appliedVersion(db, t)) < version) throw error;
    }
  }
}
