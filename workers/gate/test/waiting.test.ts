import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { toTimestamp, type Finding } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { recordsIn } from "../src/held.ts";
import worker from "../src/index.ts";
import type { OutboxMessage } from "../src/outbox.ts";
import { APP } from "./support/fixtures.ts";
import {
  api,
  choose,
  consentsOf,
  core,
  coreState,
  heldKeys,
  Jar,
  jsonPage,
  origin,
  runCron,
  setUp,
  signIn,
  until,
  view,
  visitorOf,
} from "./support/harness.ts";

const DEAD_LETTERS = "consentedge-gate-outbox-dlq";
const UNAVAILABLE = 503;

beforeEach(async () => {
  await setUp();
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  // The documents are fetched before core stops taking records.
  await view("/", { jar: new Jar() });
});

/** Core answers every consent with "not now", or takes them again. */
function consentsUnavailable(on: boolean) {
  return core({ refuse: { path: "/consents", status: UNAVAILABLE, times: on ? 10_000 : 0 } });
}

function held(count: number) {
  return until(async () => (await heldKeys()).length === count, `${count} held messages`);
}

function waitingAt(count: number) {
  return until(async () => {
    const { waiting } = await coreState();
    return waiting !== null && waiting.waiting === count && waiting;
  }, `core to hear that ${count} records wait`);
}

const finding: Finding = {
  kind: "cookie",
  decision: "unknown",
  name: "tracker",
  where: { path: "/", source: "set_cookie" },
  count: 1,
  seenAt: "2026-11-30T10:00:00.000Z",
};

test("a consent that runs out of retries is held, stays in effect, and reaches core at a later run", async () => {
  await consentsUnavailable(true);
  const jar = new Jar();
  expect((await choose(jar, "allow_all")).status).toBe(200);
  const visitor = visitorOf(jar);

  // The outbox gives up after its retries. The dead-letter queue is consumed: the record is
  // kept, and core is told that one record waits, and since when.
  await held(1);
  const report = await waitingAt(1);
  expect(report).toMatchObject({ source: "gate", waiting: 1 });
  expect(report.since).not.toBeNull();
  expect(Date.parse(report.since ?? "")).toBeLessThanOrEqual(Date.parse(report.reportedAt));
  // The report names no party and no record.
  expect(Object.keys(report).toSorted()).toEqual(["reportedAt", "since", "source", "waiting"]);
  expect((await coreState()).events).toEqual([]);

  // The visitor's choice stays in effect while its record waits.
  expect((await view("/", { jar })).status).toBe(200);
  expect((await api("/api/stats", { jar })).status).toBe(200);

  // A scheduled run while core still cannot take it: nothing is lost, and it still waits.
  await runCron();
  expect(await heldKeys()).toHaveLength(1);
  expect((await coreState()).waiting).toMatchObject({ waiting: 1 });
  expect((await api("/api/stats", { jar })).status).toBe(200);

  // Core is back: the next run delivers the record with its proof, and nothing waits.
  await consentsUnavailable(false);
  await runCron();
  const { state, consents } = await consentsOf(visitor);
  expect(consents).toHaveLength(1);
  expect(state.proofs[consents[0]?.id ?? ""]).toBeDefined();
  expect(await heldKeys()).toEqual([]);
  expect((await coreState()).waiting).toMatchObject({ waiting: 0, since: null });
  expect(visitorOf(jar)).toBe(visitor);
  expect((await api("/api/stats", { jar })).status).toBe(200);
});

test("a signed-in party's choice stays in effect while its record is held, however long", async () => {
  const jar = new Jar();
  await signIn(jar, "w1");
  const account = `person:${APP}/w1`;
  // The party's state is held before the choice.
  await until(async () => (await view("/", { jar })).status === 302, "the party to be asked");
  await consentsUnavailable(true);
  expect((await choose(jar, "allow_all")).status).toBe(200);
  await held(1);

  // Five hours later, in another browser of the same person: core's state is fetched again
  // and has no record of the choice. The state the middleware computed still stands.
  const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
  const key = `${APP}:state:${account}`;
  const stored = JSON.parse((await env.CACHE.get(key)) ?? "null") as { at: number };
  await env.CACHE.put(key, JSON.stringify({ ...stored, at: stored.at - FIVE_HOURS_MS }));
  const other = new Jar();
  await signIn(other, "w1");
  expect((await api("/api/stats", { jar: other })).status).toBe(200);
  // The renewal that followed that request asked core, and did not take the choice away.
  await until(
    async () =>
      (await coreState()).requests.filter(
        (request) => request.method === "GET" && request.path.endsWith("/consent"),
      ).length >= 2,
    "the renewal from core",
  );
  expect((await api("/api/stats", { jar: other })).status).toBe(200);
  expect((await view("/", { jar: other })).status).toBe(200);

  // When core takes the record, its state is the party's, and it is the same choice.
  await consentsUnavailable(false);
  await runCron();
  await consentsOf(account);
  expect(await heldKeys()).toEqual([]);
  expect((await api("/api/stats", { jar: other })).status).toBe(200);
});

test("a held record core refuses for good is dropped with the state computed from it", async () => {
  await consentsUnavailable(true);
  const jar = new Jar();
  await choose(jar, "allow_all");
  await held(1);
  const REFUSED = 422;
  await core({ refuse: { path: "/consents", status: REFUSED, times: 1 } });
  await runCron();
  expect(await heldKeys()).toEqual([]);
  expect((await coreState()).waiting).toMatchObject({ waiting: 0, since: null });
  // No record of the choice exists: the visitor starts again and is asked.
  expect((await view("/", { jar })).status).toBe(302);
  expect(jar.cookies.has("__Host-consentedge")).toBe(false);
});

test("reports that ran out of retries are held and delivered too, and do not count as records", async () => {
  const batch = createMessageBatch<OutboxMessage>(DEAD_LETTERS, [
    {
      id: "d0",
      timestamp: new Date("2026-11-30T10:00:00.000Z"),
      attempts: 1,
      body: { kind: "findings", findings: [finding] },
    },
  ]);
  const ctx = createExecutionContext();
  await worker.queue(batch, env, ctx);
  const result = await getQueueResult(batch, ctx);
  // The dead letter is acknowledged only because it is stored.
  expect(result.explicitAcks).toEqual(["d0"]);
  expect(await heldKeys()).toHaveLength(1);
  expect((await coreState()).waiting).toMatchObject({ waiting: 0, since: null });
  expect((await coreState()).findings).toEqual([]);

  await runCron();
  expect((await coreState()).findings).toHaveLength(1);
  expect(await heldKeys()).toEqual([]);
});

test("what waits is counted in records, and the oldest says since when", async () => {
  const event = {
    v: 0 as const,
    app: APP,
    subject: "device:counts",
    occurredAt: toTimestamp(Date.now()),
    origin: "gate" as const,
    type: "withdrawn" as const,
    declarations: ["newsletter"],
  };
  const messages: OutboxMessage[] = [
    { kind: "events", events: [event, { ...event, declarations: ["heatmaps"] }] },
    { kind: "findings", findings: [finding] },
    {
      kind: "merge",
      request: { anonymous: "device:a", account: `person:${APP}/a`, occurredAt: event.occurredAt },
    },
  ];
  expect(messages.map(recordsIn)).toEqual([2, 0, 1]);

  const batch = createMessageBatch<OutboxMessage>(
    DEAD_LETTERS,
    messages.map((body, index) => ({
      id: `d${index}`,
      // The first message has waited longest.
      timestamp: new Date(Date.parse("2026-11-30T10:00:00.000Z") + index * 60_000),
      attempts: 1,
      body,
    })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env, ctx);
  expect((await getQueueResult(batch, ctx)).explicitAcks).toHaveLength(messages.length);
  expect(await heldKeys()).toHaveLength(messages.length);
  // Three records wait: two events and a merge. The report is no record.
  expect((await coreState()).waiting).toMatchObject({
    waiting: 3,
    since: "2026-11-30T10:00:00.000Z",
  });
});
