import { env } from "cloudflare:workers";
import { EventSchema, withEventId } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import {
  archiveOldEvents,
  checkArchive,
  parseSegment,
  segmentKey,
} from "../src/archive/archive.ts";
import { GENESIS, verifyEntries } from "../src/log/chain.ts";
import { runScheduled } from "../src/scheduled.ts";
import type { Store } from "../src/store/index.ts";
import { withdrawal } from "./support/fixtures.ts";
import { clearRecords, testStore } from "./support/harness.ts";

const DAY = 86_400_000;
const NOW = Date.now();

let store: Store;

beforeEach(async () => {
  await clearRecords();
  store = await testStore();
  const objects = await env.ARCHIVE.list();
  await Promise.all(objects.objects.map((object) => env.ARCHIVE.delete(object.key)));
});

/** Appends `count` events that core received `daysAgo` days ago. */
async function seed(count: number, daysAgo: number, prefix: string): Promise<void> {
  const receivedAt = new Date(NOW - daysAgo * DAY).toISOString();
  const events = await Promise.all(
    Array.from({ length: count }, (_unused, index) =>
      withEventId(
        v.parse(
          EventSchema,
          withdrawal("app-a", `person:app-a/${prefix}${index}`, ["newsletter"], "app", receivedAt),
        ),
      ),
    ),
  );
  await store.appendEvents("app-a", events, { receivedAt });
}

function archive(afterDays = 30, segmentSize = 10) {
  return archiveOldEvents({ store, bucket: env.ARCHIVE, now: NOW, afterDays, segmentSize });
}

async function rowCount(): Promise<number> {
  const row = await env.DB.prepare("SELECT count(*) AS n FROM events").first<{ n: number }>();
  return row?.n ?? 0;
}

test("old stretches of the log are written to the bucket as verified, anchored segments", async () => {
  await seed(25, 100, "old");
  await seed(5, 10, "new");
  const written = await archive();
  expect(written.map((segment) => [segment.fromSeq, segment.toSeq])).toEqual([
    [1, 10],
    [11, 20],
    // Shorter than a segment, but long overdue.
    [21, 25],
  ]);
  expect(written[0]?.prevHash).toBe(GENESIS.hash);
  expect(written[1]?.prevHash).toBe(written[0]?.headHash);
  expect(written[0]?.objectKey).toBe(segmentKey(1, 10));
  expect(await store.listArchiveSegments()).toEqual(written);

  // Each object holds the entries themselves and verifies as a chain from its anchor.
  let anchor = GENESIS;
  for (const segment of written) {
    const object = await env.ARCHIVE.get(segment.objectKey);
    const entries = parseSegment((await object?.text()) ?? "");
    expect(entries).toHaveLength(segment.toSeq - segment.fromSeq + 1);
    const verified = await verifyEntries(entries, anchor);
    expect(verified).toMatchObject({
      ok: true,
      head: { seq: segment.toSeq, hash: segment.headHash },
    });
    anchor = { seq: segment.toSeq, hash: segment.headHash };
  }
  expect(await checkArchive(store, env.ARCHIVE)).toEqual({
    segments: 3,
    archivedUpTo: 25,
    ok: true,
    deep: false,
  });
  expect(await checkArchive(store, env.ARCHIVE, true)).toMatchObject({ ok: true, deep: true });

  // Nothing is archived twice, and the newer entries wait their turn.
  expect(await archive()).toEqual([]);
  expect((await env.ARCHIVE.list()).objects).toHaveLength(3);

  // The archive is a copy: the database still has every entry, so sync and intake are unaffected.
  expect(await rowCount()).toBe(30);
  expect(await store.verifyLog()).toMatchObject({ ok: true, checked: 30, complete: true });
});

test("archiving is off by default, waits for a full segment, and continues where it stopped", async () => {
  await seed(4, 30.5, "a");
  expect(await archive(0)).toEqual([]);
  // Four entries just past the age: not a full segment, not yet a day overdue.
  expect(await archive(30)).toEqual([]);
  // A day later they are written although the segment is short.
  expect(
    (
      await archiveOldEvents({
        store,
        bucket: env.ARCHIVE,
        now: NOW + DAY,
        afterDays: 30,
        segmentSize: 10,
      })
    ).map((segment) => [segment.fromSeq, segment.toSeq]),
  ).toEqual([[1, 4]]);
  await seed(10, 0, "b");
  const later = await archiveOldEvents({
    store,
    bucket: env.ARCHIVE,
    now: NOW + 40 * DAY,
    afterDays: 30,
    segmentSize: 10,
  });
  expect(later.map((segment) => [segment.fromSeq, segment.toSeq])).toEqual([[5, 14]]);
  expect(await checkArchive(store, env.ARCHIVE, true)).toMatchObject({
    ok: true,
    archivedUpTo: 14,
  });
});

test("one run writes a bounded number of segments", async () => {
  await seed(70, 100, "x");
  expect(await archive()).toHaveLength(5);
  expect(await archive()).toHaveLength(2);
});

test("a rewritten or shortened log no longer matches the archive", async () => {
  await seed(20, 100, "old");
  await archive();
  await env.DB.prepare("UPDATE events SET entry_hash = ? WHERE seq = 20")
    .bind(`sha256:${"1".repeat(64)}`)
    .run();
  expect(await checkArchive(store, env.ARCHIVE)).toMatchObject({
    ok: false,
    fault: { fromSeq: 11, fault: "log_mismatch" },
  });
  await env.DB.prepare("DELETE FROM events WHERE seq > 5").run();
  expect(await checkArchive(store, env.ARCHIVE)).toMatchObject({
    ok: false,
    fault: { fromSeq: 1, fault: "log_mismatch" },
  });
});

test("a changed or missing archive object is found by the deep check", async () => {
  await seed(20, 100, "old");
  const [first, second] = await archive();
  const body = (await (await env.ARCHIVE.get(first?.objectKey ?? ""))?.text()) ?? "";
  await env.ARCHIVE.put(first?.objectKey ?? "", body.replace("newsletter", "analytics"));
  expect(await checkArchive(store, env.ARCHIVE)).toMatchObject({ ok: true });
  expect(await checkArchive(store, env.ARCHIVE, true)).toMatchObject({
    ok: false,
    fault: { fromSeq: 1, fault: "object_changed" },
  });
  await env.ARCHIVE.put(first?.objectKey ?? "", body);
  await env.ARCHIVE.delete(second?.objectKey ?? "");
  expect(await checkArchive(store, env.ARCHIVE, true)).toMatchObject({
    ok: false,
    fault: { fromSeq: 11, fault: "object_missing" },
  });
});

test("a stretch that does not verify is not archived", async () => {
  await seed(10, 100, "old");
  await env.DB.prepare(
    "UPDATE events SET body = replace(body, 'newsletter', 'analytics') WHERE seq = 7",
  ).run();
  expect(await archive()).toEqual([]);
  expect((await env.ARCHIVE.list()).objects).toEqual([]);
});

test("the scheduled run archives when the variable sets an age, and forgets expired token IDs", async () => {
  await seed(1000, 100, "old");
  await store.rememberToken("app-a:expired", new Date(NOW - 1000).toISOString());
  await store.rememberToken("app-a:valid", new Date(NOW + 60_000).toISOString());
  expect(await store.rememberToken("app-a:valid", new Date(NOW + 60_000).toISOString())).toBe(
    false,
  );

  const off = await runScheduled(env, NOW);
  expect(off).toMatchObject({ archived: 0, tokensForgotten: 1, inForce: [], requestsChanged: 0 });
  const on = await runScheduled({ ...env, ARCHIVE_AFTER_DAYS: "30" }, NOW);
  expect(on).toMatchObject({ archived: 1, tokensForgotten: 0 });
  expect(await store.listArchiveSegments()).toHaveLength(1);
  // The expired ID may be used again; the valid one is still refused.
  expect(await store.rememberToken("app-a:expired", new Date(NOW + 1000).toISOString())).toBe(true);
  expect(await store.rememberToken("app-a:valid", new Date(NOW + 60_000).toISOString())).toBe(
    false,
  );
  // Without an origin core cannot sign the status polls, and says so.
  expect((await runScheduled({ ...env, CORE_ORIGIN: "" }, NOW)).requestsChanged).toBeNull();
});
