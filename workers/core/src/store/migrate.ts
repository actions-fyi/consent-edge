/**
 * Runtime schema migration (architecture, "Deployment": "Core migrates its own schema at runtime,
 * behind a Durable Object lock. No extra deploy command is needed").
 *
 * The SQL files Drizzle generates are bundled into `migrations.generated.json` by
 * `scripts/bundle-migrations.mjs`, because a Worker has no file system to read them from. What is
 * applied is recorded in `__drizzle_migrations`, the table Drizzle's own migrator uses, with the
 * same two values per migration, so either mechanism sees the other's work.
 *
 * Each isolate asks once whether the schema is current: one indexed single-row query. Only if it
 * is not does the isolate call the lock, which applies what is pending, one transaction per
 * migration.
 */
import bundled from "./migrations.generated.json";
import type { MigrationLock } from "./migration-lock.ts";

/** One generated migration. */
export interface Migration {
  /** File name without extension, e.g. `0000_initial`. */
  tag: string;
  /** Creation time from Drizzle's journal, in milliseconds; migrations are ordered by it. */
  when: number;
  /** SHA-256 of the SQL file, hex. */
  hash: string;
  statements: string[];
}

/** The migrations this build of core carries, oldest first. */
export const MIGRATIONS: readonly Migration[] = bundled;

const TABLE = "__drizzle_migrations";

/** What an isolate learned about the schema on its first request. */
export interface SchemaReport {
  /** Tags of the migrations applied because of this isolate's call. Empty if none were pending. */
  applied: string[];
  /** True when the schema was outdated and the lock was called. */
  viaLock: boolean;
  /** How long the check, and the migration if any, took, in milliseconds. */
  ms: number;
}

/** The bindings migration needs. */
export type MigrationEnv = Pick<Env, "DB"> & {
  MIGRATION_LOCK: DurableObjectNamespace<MigrationLock>;
};

/**
 * `created_at` of the newest applied migration; null for a database without any. One query.
 */
export async function appliedUpTo(database: D1Database): Promise<number | null> {
  try {
    const row = await database
      .prepare(`SELECT created_at FROM ${TABLE} ORDER BY created_at DESC LIMIT 1`)
      .first<{ created_at: number }>();
    return row ? Number(row.created_at) : null;
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return null;
    throw error;
  }
}

/** The migrations newer than what the database has applied. */
export function pendingAfter(
  applied: number | null,
  migrations: readonly Migration[] = MIGRATIONS,
): Migration[] {
  return migrations.filter((migration) => applied === null || migration.when > applied);
}

/**
 * Applies the pending migrations in order, each with its bookkeeping row in one transaction.
 * Must run behind the lock: two callers at once would both try to create the same tables. If that
 * ever happened, the second transaction would fail on the first statement and change nothing.
 */
export async function applyPending(
  database: D1Database,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<string[]> {
  await database
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${TABLE} (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)`,
    )
    .run();
  const applied: string[] = [];
  for (const migration of pendingAfter(await appliedUpTo(database), migrations)) {
    await database.batch([
      ...migration.statements.map((statement) => database.prepare(statement)),
      database
        .prepare(`INSERT INTO ${TABLE} (hash, created_at) VALUES (?, ?)`)
        .bind(migration.hash, migration.when),
    ]);
    applied.push(migration.tag);
  }
  return applied;
}

let ready: Promise<SchemaReport> | undefined;

async function check(env: MigrationEnv): Promise<SchemaReport> {
  const started = Date.now();
  if (pendingAfter(await appliedUpTo(env.DB)).length === 0) {
    return { applied: [], viaLock: false, ms: Date.now() - started };
  }
  const lock = env.MIGRATION_LOCK.get(env.MIGRATION_LOCK.idFromName("schema"));
  const applied = await lock.migrate();
  return { applied, viaLock: true, ms: Date.now() - started };
}

/**
 * Makes sure the schema is current before the isolate serves from the store. The first call of an
 * isolate checks, and migrates if needed; every later call returns the same settled promise. A
 * failed attempt is forgotten, so the next request tries again.
 */
export function ensureSchema(env: MigrationEnv): Promise<SchemaReport> {
  ready ??= check(env).catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

/** Makes the isolate check the schema again on the next call. For tests. */
export function forgetSchema(): void {
  ready = undefined;
}
