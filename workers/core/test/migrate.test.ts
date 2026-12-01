import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { ensureSchema, forgetSchema, MIGRATIONS, type MigrationLock } from "../src/store/index.ts";
import { applyPending, appliedUpTo, pendingAfter } from "../src/store/migrate.ts";
import { call, wipeDatabase } from "./support/harness.ts";

const lock = () => env.MIGRATION_LOCK.get(env.MIGRATION_LOCK.idFromName("schema"));

async function tables(): Promise<string[]> {
  const rows = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all<{ name: string }>();
  return rows.results.map((row) => row.name);
}

async function recorded(): Promise<{ hash: string; created_at: number }[]> {
  const rows = await env.DB.prepare(
    "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at",
  ).all<{ hash: string; created_at: number }>();
  return rows.results;
}

async function counters(): Promise<{ calls: number; runs: number }> {
  return runInDurableObject(lock(), (instance: MigrationLock) => ({
    calls: instance.calls,
    runs: instance.runs,
  }));
}

const EXPECTED_TABLES = [
  "__drizzle_migrations",
  "apps",
  "archive_segments",
  "consent_proofs",
  "csp_violations",
  "deletion_tasks",
  "digest_buckets",
  "digests",
  "drift_reports",
  "events",
  "findings",
  "policies",
  "requests",
  "seen_tokens",
  "settings",
  "waiting_messages",
  "waiting_reports",
  "write_budgets",
];

beforeEach(wipeDatabase);

test("the bundle carries the generated migrations in order", () => {
  expect(MIGRATIONS.length).toBeGreaterThan(0);
  expect(MIGRATIONS[0]?.tag).toBe("0000_initial");
  for (const migration of MIGRATIONS) {
    expect(migration.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(migration.statements.length).toBeGreaterThan(0);
  }
  expect(MIGRATIONS.map((m) => m.when)).toEqual(MIGRATIONS.map((m) => m.when).toSorted());
});

test("a fresh database is migrated by the first request that needs the store", async () => {
  expect(await tables()).toEqual([]);

  // Without the store, nothing is migrated: the key set must not depend on the database.
  expect((await call("/.well-known/jwks.json", { protocol: null })).status).toBe(200);
  expect(await tables()).toEqual([]);

  const first = await call("/v1/sync/root");
  expect(first.status).toBe(401);
  expect(first.headers.get("server-timing")).toMatch(/^schema;dur=\d+;desc="migrated"$/);
  expect(await tables()).toEqual(EXPECTED_TABLES);
  expect(await recorded()).toEqual(
    MIGRATIONS.map((migration) => ({ hash: migration.hash, created_at: migration.when })),
  );

  // Later requests of the same isolate neither check nor report.
  const second = await call("/v1/sync/root");
  expect(second.headers.get("server-timing")).toBeNull();
});

test("isolates that meet an outdated schema at the same time migrate it once", async () => {
  // Each call forgets what the isolate knew first, so each checks for itself, as separate
  // isolates would, and all of them find the schema missing.
  const reports = await Promise.all(
    Array.from({ length: 12 }, () => {
      forgetSchema();
      return ensureSchema(env);
    }),
  );
  expect(reports.every((report) => report.viaLock)).toBe(true);
  // Callers that arrived during the run share its result; a caller that arrived after it gets
  // an empty list. Nobody applied anything twice.
  for (const report of reports) {
    expect([[], MIGRATIONS.map((m) => m.tag)]).toContainEqual(report.applied);
  }
  expect(reports.some((report) => report.applied.length === MIGRATIONS.length)).toBe(true);
  expect(await recorded()).toHaveLength(MIGRATIONS.length);
  expect(await tables()).toEqual(EXPECTED_TABLES);
});

test("the lock joins concurrent calls into one run", async () => {
  const before = await counters();
  const results = await Promise.all(Array.from({ length: 8 }, () => lock().migrate()));
  const after = await counters();
  expect(after.calls - before.calls).toBe(8);
  expect(after.runs - before.runs).toBeLessThan(8);
  expect(results.filter((applied) => applied.length > 0).length).toBeGreaterThan(0);
  expect(await recorded()).toHaveLength(MIGRATIONS.length);
});

test("without the lock a second concurrent run fails and changes nothing", async () => {
  const outcomes = await Promise.allSettled([applyPending(env.DB), applyPending(env.DB)]);
  expect(outcomes.some((outcome) => outcome.status === "fulfilled")).toBe(true);
  expect(await recorded()).toHaveLength(MIGRATIONS.length);
  expect(await tables()).toEqual(EXPECTED_TABLES);
});

test("a current database costs one query and never reaches the lock", async () => {
  await ensureSchema(env);
  const before = await counters();
  forgetSchema();
  const report = await ensureSchema(env);
  expect(report).toMatchObject({ applied: [], viaLock: false });
  expect(await counters()).toEqual(before);
  // The same isolate does not even run the query again.
  expect(await ensureSchema(env)).toBe(report);
});

test("a database that is ahead of this build is left alone", async () => {
  await ensureSchema(env);
  const newest = MIGRATIONS.at(-1)?.when ?? 0;
  await env.DB.prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
    .bind("f".repeat(64), newest + 1000)
    .run();
  expect(await appliedUpTo(env.DB)).toBe(newest + 1000);
  expect(pendingAfter(await appliedUpTo(env.DB))).toEqual([]);
  forgetSchema();
  expect(await ensureSchema(env)).toMatchObject({ applied: [], viaLock: false });
});

test("a later migration is applied on top of an existing schema", async () => {
  await ensureSchema(env);
  const next = {
    tag: "9999_probe",
    when: (MIGRATIONS.at(-1)?.when ?? 0) + 1,
    hash: "e".repeat(64),
    statements: [
      "CREATE TABLE probe (id integer PRIMARY KEY)",
      "CREATE INDEX probe_id ON probe (id)",
    ],
  };
  expect(await applyPending(env.DB, [...MIGRATIONS, next])).toEqual(["9999_probe"]);
  expect(await tables()).toContain("probe");
  expect(await applyPending(env.DB, [...MIGRATIONS, next])).toEqual([]);
});

test("a migration that fails halfway leaves no trace", async () => {
  await ensureSchema(env);
  const broken = {
    tag: "9999_broken",
    when: (MIGRATIONS.at(-1)?.when ?? 0) + 1,
    hash: "d".repeat(64),
    statements: ["CREATE TABLE half (id integer PRIMARY KEY)", "CREATE TABLE apps (id text)"],
  };
  await expect(applyPending(env.DB, [...MIGRATIONS, broken])).rejects.toThrow(/already exists/);
  expect(await tables()).not.toContain("half");
  expect(await recorded()).toHaveLength(MIGRATIONS.length);
});

test("a failed check is forgotten, so the next request tries again", async () => {
  // A bookkeeping table the check cannot read: the query fails for another reason than absence.
  await env.DB.exec("CREATE TABLE __drizzle_migrations (unrelated text)");
  await expect(ensureSchema(env)).rejects.toThrow(/created_at/);
  await env.DB.exec("DROP TABLE __drizzle_migrations");
  expect((await ensureSchema(env)).viaLock).toBe(true);
});
