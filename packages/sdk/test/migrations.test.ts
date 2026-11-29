import { expect, test } from "vitest";
import { DEFAULT_TABLE_PREFIX, SCHEMA_VERSION } from "../src/index.ts";
import { ALICE, harness, NEWSLETTER } from "./support/fixtures.ts";

test("the SDK creates its own tables, once, under its prefix", async () => {
  const h = await harness();
  const tables = async (): Promise<string[]> =>
    (
      await h.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ORDER BY name",
        )
        .bind(`${h.prefix}%`)
        .all<{ name: string }>()
    ).results.map((row) => row.name.slice(h.prefix.length));

  expect(await tables()).toEqual([]);
  await h.ce.migrate();
  expect(await tables()).toEqual([
    "announced",
    "buckets",
    "deletions",
    "digests",
    "dirty",
    "documents",
    "events",
    "grants",
    "meta",
    "migrations",
    "outbox",
    "policies",
    "requests",
    "seen",
    "versions",
  ]);
  expect(DEFAULT_TABLE_PREFIX).toBe("consentedge_");

  // Running again, from this instance or another isolate, changes nothing.
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await h.ce.migrate();
  const second = h.another();
  await Promise.all([second.migrate(), h.another().migrate()]);
  expect(await second.entitled(ALICE, NEWSLETTER)).toBe(true);
  const versions = await h.db
    .prepare(`SELECT version FROM ${h.prefix}migrations`)
    .all<{ version: number }>();
  expect(versions.results.map((row) => row.version)).toEqual(
    Array.from({ length: SCHEMA_VERSION }, (_, index) => index + 1),
  );
});

test("isolates that migrate a fresh database at the same time all end up ready", async () => {
  const h = await harness();
  const instances = Array.from({ length: 6 }, () => h.another());
  await Promise.all(instances.map((instance) => instance.migrate()));
  const versions = await h.db
    .prepare(`SELECT version FROM ${h.prefix}migrations ORDER BY version`)
    .all<{ version: number }>();
  expect(versions.results.at(-1)).toEqual({ version: SCHEMA_VERSION });
  const columns = await h.db
    .prepare(`SELECT name FROM pragma_table_info('${h.prefix}requests')`)
    .all<{ name: string }>();
  expect(columns.results.filter((column) => column.name === "reported_status")).toHaveLength(1);
});

test("tables are created at first use without an explicit migrate", async () => {
  const h = await harness();
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);
  expect((await h.ce.status()).outbox).toEqual({ pending: 0, retrying: 0, rejected: 0 });
});

test("the records hold identifiers only", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({
    subject: ALICE,
    purpose: NEWSLETTER,
    context: { locale: "de", region: "DE" },
  });
  const columns = await h.db
    .prepare(
      `SELECT m.name AS tbl, p.name AS col FROM sqlite_master m, pragma_table_info(m.name) p
       WHERE m.type = 'table' AND m.name LIKE ?`,
    )
    .bind(`${h.prefix}%`)
    .all<{ tbl: string; col: string }>();
  const names = columns.results.map((row) => row.col);
  expect(names.length).toBeGreaterThan(40);
  for (const name of names) expect(name).not.toMatch(/ip|agent|email|name$|text|note|comment/i);
});
