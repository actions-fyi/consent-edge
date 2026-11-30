import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { ConfigurationError, SCHEMA_VERSION } from "../src/index.ts";
import { migrate } from "../src/db/migrations.ts";
import { tableNames } from "../src/db/tables.ts";

test("the SDK's tables are created once, under the prefix, by any number of callers", async () => {
  const t = tableNames(`m${Date.now().toString(36)}_`);
  await Promise.all([migrate(env.DB, t, 1), migrate(env.DB, t, 2), migrate(env.DB, t, 3)]);
  await migrate(env.DB, t, 4);
  const versions = await env.DB.prepare(`SELECT version FROM ${t.migrations}`).all();
  expect(versions.results).toEqual(
    Array.from({ length: SCHEMA_VERSION }, (_, index) => ({ version: index + 1 })),
  );
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ?",
  )
    .bind(`${t.events.slice(0, -"events".length)}%`)
    .all<{ name: string }>();
  expect(tables.results.map((row) => row.name).toSorted()).toEqual(Object.values(t).toSorted());
});

test("no table of the SDK has a place for an IP address, a user agent or free text", async () => {
  const t = tableNames(`n${Date.now().toString(36)}_`);
  await migrate(env.DB, t, 1);
  const columns: string[] = [];
  for (const name of Object.values(t)) {
    const info = await env.DB.prepare(`PRAGMA table_info(${name})`).all<{ name: string }>();
    columns.push(...info.results.map((row) => row.name));
  }
  expect(columns.filter((name) => /ip|agent|note|comment|text|message/i.test(name))).toEqual([]);
});

test("a table prefix becomes part of SQL, so its form is checked", () => {
  expect(() => tableNames("Bad-Prefix;")).toThrow(ConfigurationError);
  expect(tableNames().events).toBe("consentedge_events");
});
