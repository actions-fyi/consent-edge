/**
 * Two questions: does digest comparison stay cheap at 100,000 subjects in D1? And how long
 * does the first request wait for the runtime migration?
 *
 * Loads BENCH_SUBJECTS subjects (one event each) into local D1 through the store's own append
 * path, then measures intake and the sync reads. Run with
 * `pnpm --filter @consentedge/core bench`; the numbers are printed.
 */
/* oxlint-disable no-console */
import { bucketOf, eventId, rootDigest } from "@consentedge/schema";
import type { EventInput, StoredEvent } from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { ensureSchema, forgetSchema, type Store } from "../src/store/index.ts";
import { inForce, setUp, withdrawal } from "../test/support/fixtures.ts";
import { callJson, registerApp, testStore, wipeDatabase } from "../test/support/harness.ts";

const SUBJECTS = Number(env.BENCH_SUBJECTS ?? "100000");
const BATCH = 500;
const APP = "app-a";
const OPTIONS = { receivedAt: "2026-11-29T12:00:00.000Z" };

/** One record of a person of the app: a withdrawal, which needs no proof. */
function record(person: string, occurredAt?: string, declaration = "newsletter"): EventInput {
  return withdrawal(APP, `person:${APP}/${person}`, [declaration], "app", occurredAt);
}

async function stored(event: EventInput): Promise<StoredEvent> {
  return { ...event, id: await eventId(event) } as StoredEvent;
}

function summary(samples: number[]): string {
  const sorted = samples.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return `median ${at(0.5).toFixed(1)} ms, p90 ${at(0.9).toFixed(1)} ms, max ${at(1).toFixed(1)} ms (n=${sorted.length})`;
}

async function timed<T>(run: () => Promise<T>): Promise<[number, T]> {
  const started = performance.now();
  const result = await run();
  return [performance.now() - started, result];
}

async function sample(times: number, run: (i: number) => Promise<unknown>): Promise<number[]> {
  const samples: number[] = [];
  for (let i = 0; i < times; i++) samples.push((await timed(() => run(i)))[0]);
  return samples;
}

async function load(store: Store, from: number, to: number): Promise<void> {
  for (let start = from; start < to; start += BATCH) {
    const events = await Promise.all(
      Array.from({ length: Math.min(BATCH, to - start) }, (_, i) =>
        stored(record(`s${start + i}`, "2026-11-29T11:00:00.000Z")),
      ),
    );
    const [ms, result] = await timed(() => store.appendEvents(APP, events, OPTIONS));
    expect(result.outcomes.every((outcome) => outcome === "stored")).toBe(true);
    const loaded = start + events.length;
    if (loaded === BATCH || loaded % 10_000 === 0 || loaded === to) {
      console.log(
        `  loaded ${loaded} subjects; last batch of ${events.length}: ${ms.toFixed(0)} ms`,
      );
    }
  }
}

test("S6: how long the first request waits for the migration", async () => {
  const fresh: number[] = [];
  for (let i = 0; i < 10; i++) {
    await wipeDatabase();
    const report = await ensureSchema(env);
    expect(report.viaLock).toBe(true);
    fresh.push(report.ms);
  }
  const current: number[] = [];
  for (let i = 0; i < 50; i++) {
    forgetSchema();
    const [ms, report] = await timed(() => ensureSchema(env));
    expect(report.viaLock).toBe(false);
    current.push(ms);
  }
  console.log(`S6 first request, fresh database (check + lock + migrate): ${summary(fresh)}`);
  console.log(`S6 first request, current database (one query): ${summary(current)}`);
});

test(`S3: intake and sync reads with ${SUBJECTS} subjects`, async () => {
  await wipeDatabase();
  const store = await testStore();
  await registerApp(APP);
  await setUp();
  await inForce(APP);

  const [loadMs] = await timed(() => load(store, 0, SUBJECTS));
  console.log(
    `S3 load: ${SUBJECTS} subjects in ${(loadMs / 1000).toFixed(1)} s (${((loadMs / SUBJECTS) * 1000).toFixed(0)} µs per event, batches of ${BATCH})`,
  );

  const counts = await env.DB.prepare(
    "SELECT (SELECT count(*) FROM events) AS events, (SELECT count(*) FROM digests) AS subjects, (SELECT count(*) FROM digest_buckets) AS buckets, (SELECT max(subjects) FROM digest_buckets) AS largest",
  ).first<{ events: number; subjects: number; buckets: number; largest: number }>();
  const meta = (await env.DB.prepare("SELECT 1").run()).meta;
  console.log(
    `S3 state: ${JSON.stringify(counts)}, database size ${(meta.size_after / 1e6).toFixed(1)} MB`,
  );
  expect(counts?.subjects).toBe(SUBJECTS);

  const single = await sample(40, async (i) =>
    store.appendEvents(APP, [await stored(record(`single${i}`))], OPTIONS),
  );
  console.log(`S3 intake, 1 event, new subject: ${summary(single)}`);

  const again = await sample(40, async (i) =>
    store.appendEvents(
      APP,
      [await stored(record(`s${i * 7}`, "2026-11-29T11:30:00.000Z", "analytics"))],
      OPTIONS,
    ),
  );
  console.log(`S3 intake, 1 event, existing subject: ${summary(again)}`);

  const duplicate = await sample(40, async (i) =>
    store.appendEvents(APP, [await stored(record(`single${i}`))], OPTIONS),
  );
  console.log(`S3 intake, 1 duplicate event (nothing written): ${summary(duplicate)}`);

  const batches = await sample(5, async (i) => {
    const events = await Promise.all(
      Array.from({ length: BATCH }, (_, j) => stored(record(`batch${i}x${j}`))),
    );
    return store.appendEvents(APP, events, OPTIONS);
  });
  console.log(
    `S3 intake, batch of ${BATCH} new subjects (touches ~220 buckets): ${summary(batches)}`,
  );

  const http = await sample(20, async (i) => {
    const { status } = await callJson("/v1/events", {
      as: APP,
      body: { events: [record(`http${i}`)] },
    });
    expect(status).toBe(200);
  });
  console.log(`S3 POST /v1/events, 1 event, with token verification: ${summary(http)}`);

  const root = await sample(40, async () => rootDigest(await store.bucketDigests(APP)));
  console.log(`S3 root read (256 rows, root hashed): ${summary(root)}`);

  const bucketNumber = await bucketOf(`person:${APP}/s1`);
  let bucketSize = 0;
  const bucket = await sample(40, async (i) => {
    bucketSize = (await store.bucket(APP, (bucketNumber + i) % 256)).subjects.length;
  });
  console.log(`S3 bucket read (~${bucketSize} subjects per bucket): ${summary(bucket)}`);

  const subject = await sample(40, async (i) =>
    store.subjectEvents(APP, `person:${APP}/s${i * 11}`),
  );
  console.log(`S3 subject events read: ${summary(subject)}`);

  const httpRoot = await sample(20, async () => {
    expect((await callJson("/v1/sync/root", { as: APP })).status).toBe(200);
  });
  console.log(`S3 GET /v1/sync/root over HTTP, with token verification: ${summary(httpRoot)}`);

  const [verifyMs, verification] = await timed(() => store.verifyLog({ limit: 5000 }));
  expect(verification.ok).toBe(true);
  console.log(`S3 verifying 5000 log entries: ${verifyMs.toFixed(0)} ms`);
});
