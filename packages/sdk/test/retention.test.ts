import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { toTimestamp } from "@consentedge/schema";
import { maintain } from "../src/index.ts";
import { sweepRetention } from "../src/retention.ts";
import { DAY, world } from "./support/harness.ts";

test("data older than its declaration's retention is removed, declaration by declaration", async () => {
  const w = await world();
  const { DB, FILES } = env;
  const [old, young] = [w.user(), w.user()];
  const days = (n: number): number => w.clock.now - n * DAY;
  for (const [id, age] of [
    [old, 100],
    [young, 10],
  ] as const) {
    await DB.batch([
      // The account is as old as the newsletter data here; only the newsletter's P90D has passed.
      DB.prepare(
        "INSERT INTO users (id, email, created_at, digest_day, digest_since) VALUES (?, 'a@example.test', ?, 'mon', ?)",
      ).bind(id, days(age), days(age)),
      DB.prepare("INSERT INTO drafts (user_id, subject_line, created_at) VALUES (?, 'x', ?)").bind(
        id,
        Math.floor(days(age) / 1000),
      ),
      DB.prepare("INSERT INTO page_views (user_id, path, seen_at) VALUES (?, '/', ?)").bind(
        id,
        toTimestamp(days(age)),
      ),
    ]);
    await FILES.put(`avatar/${id}`, "png", { customMetadata: { "consentedge-labels": "account" } });
  }
  const state = async (id: string) => ({
    user: await DB.prepare("SELECT email, digest_day FROM users WHERE id = ?").bind(id).first(),
    drafts: (await DB.prepare("SELECT 1 FROM drafts WHERE user_id = ?").bind(id).all()).results
      .length,
    views: (await DB.prepare("SELECT 1 FROM page_views WHERE user_id = ?").bind(id).all()).results
      .length,
    avatar: (await FILES.head(`avatar/${id}`)) !== null,
  });

  // account P2Y, newsletter P90D, performance-tracking P30D; the others have no retention.
  expect(await sweepRetention(w.inst)).toEqual({ swept: 3, failed: 0 });
  expect(await state(old)).toEqual({
    user: { email: "a@example.test", digest_day: null },
    drafts: 0,
    views: 0,
    avatar: true,
  });
  expect(await state(young)).toEqual({
    user: { email: "a@example.test", digest_day: "mon" },
    drafts: 1,
    views: 1,
    avatar: true,
  });

  // Two years on, the accounts themselves have passed their retention: rows and objects go.
  w.clock.now += 2 * 366 * DAY;
  await sweepRetention(w.inst);
  expect(await state(young)).toEqual({ user: null, drafts: 0, views: 0, avatar: false });
});

test("a sweep that fails is reported and does not stop the others", async () => {
  const w = await world();
  await env.DB.prepare("ALTER TABLE page_views RENAME TO page_views_away").run();
  try {
    expect(await sweepRetention(w.inst)).toEqual({ swept: 2, failed: 1 });
    expect(w.errors.map((failure) => failure.area)).toEqual(["retention"]);
  } finally {
    await env.DB.prepare("ALTER TABLE page_views_away RENAME TO page_views").run();
  }
});

test("maintenance runs sync, deletions, requests and the retention sweep", async () => {
  const w = await world();
  const run = await w.background(() => maintain());
  expect(run).toMatchObject({
    sync: { ok: true, complete: true, policyChanged: true },
    deletions: { failed: 0 },
    requests: { completed: 0, open: 0 },
    retention: { swept: 3, failed: 0 },
  });

  // On a scheduled event the wrapper runs it by itself.
  const auto = await world({ maintainOnSchedule: true });
  await auto.background(() => undefined);
  expect(auto.core.calls).toContain("GET /v1/sync/root");
});
