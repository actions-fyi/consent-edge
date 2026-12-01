import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { WaitingReportResponseSchema } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import type { WaitingStatus } from "../src/admin/types.ts";
import { defaultDeps } from "../src/deps.ts";
import { handleQueue, isDeadLetterQueue } from "../src/queue.ts";
import { runScheduled } from "../src/scheduled.ts";
import type { QueueMessage } from "../src/webhooks/messages.ts";
import { at } from "./support/fixtures.ts";
import {
  callAdmin,
  callJson,
  clearRecords,
  controlApp,
  ORIGIN,
  received,
  registerApp,
  testStore,
} from "./support/harness.ts";

const APP = "app-waiting";
const DLQ = "consentedge-webhooks-dlq";
const WAITING = `/v1/apps/${APP}/waiting`;

function poke(id: string): QueueMessage {
  return {
    kind: "webhook",
    app: APP,
    id,
    origin: ORIGIN,
    webhook: { type: "sync.poke", subjects: [`person:${APP}/u1`] },
  };
}

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
});

/** Runs the consumer on a batch of the dead-letter queue and reports how each was settled. */
async function deadLetters(bodies: unknown[], sentAt = new Date()) {
  const batch = createMessageBatch(
    DLQ,
    bodies.map((body, index) => ({ id: `dead-${index}`, timestamp: sentAt, attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  const sent: string[] = [];
  await handleQueue(batch, env, ctx, {
    ...defaultDeps(),
    send: async (request) => {
      sent.push(request.url);
      return new Response(null, { status: 204 });
    },
  });
  return { result: await getQueueResult(batch, ctx), sent };
}

/** Lets the time a waiting message waits before its next try pass. */
async function makeDue(): Promise<void> {
  await env.DB.prepare("UPDATE waiting_messages SET next_try_at = ?").bind(at(-1000)).run();
}

const pokesReceived = async () =>
  (await received(APP)).filter((request) => request.path === "/webhooks").length;

test("the dead-letter queue is told from the webhook queue by its name", () => {
  expect(isDeadLetterQueue("consentedge-webhooks-dlq")).toBe(true);
  expect(isDeadLetterQueue("consent-hooks-dlq")).toBe(true);
  expect(isDeadLetterQueue("consentedge-webhooks")).toBe(false);
});

test("a message from the dead-letter queue is kept in the database, not delivered and not lost", async () => {
  const sentAt = new Date(Date.now() - 3_600_000);
  const { result, sent } = await deadLetters([poke("d1"), poke("d2")], sentAt);
  // Kept, then acknowledged. Nothing is delivered from here: the scheduled run does that.
  expect(result.explicitAcks.toSorted()).toEqual(["dead-0", "dead-1"]);
  expect(result.retryMessages).toEqual([]);
  expect(sent).toEqual([]);
  const store = await testStore();
  expect(await store.countMessages()).toEqual({ waiting: 2, since: sentAt.toISOString() });
  // A batch delivered twice is kept once.
  await deadLetters([poke("d1"), poke("d2")], sentAt);
  expect((await store.countMessages()).waiting).toBe(2);

  // The admin dashboard shows how many wait and since when.
  const status = await callAdmin<WaitingStatus>("/waiting");
  expect(status.status).toBe(200);
  expect(status.body.core).toEqual({ waiting: 2, since: sentAt.toISOString() });
});

test("a message core cannot read is acknowledged: nobody could deliver it", async () => {
  const { result } = await deadLetters([{ kind: "nonsense" }, "text"]);
  expect(result.explicitAcks.toSorted()).toEqual(["dead-0", "dead-1"]);
  expect((await (await testStore()).countMessages()).waiting).toBe(0);
});

test("the scheduled run offers a waiting message again until the app takes it", async () => {
  await deadLetters([poke("d1")]);
  const store = await testStore();
  const now = Date.now();

  // The app is still down: the message stays, and waits longer before the next try.
  await controlApp(APP, { failWebhooks: 2 });
  const first = await runScheduled(env, now);
  expect(first.waiting).toEqual({ delivered: 0, waiting: 1 });
  expect(await pokesReceived()).toBe(1);
  // Not due again at once: the same moment tries nothing.
  const same = await runScheduled(env, now);
  expect(same.waiting).toEqual({ delivered: 0, waiting: 1 });
  expect(await pokesReceived()).toBe(1);
  const [held] = await store.dueMessages(at(86_400_000), 10);
  expect(held).toMatchObject({ id: "dead-0", kind: "webhook", app: APP, attempts: 1 });
  expect(Date.parse(held?.nextTryAt ?? "")).toBeGreaterThan(now);

  // Later it is tried again; the app answers 503 once more, and the wait grows.
  await makeDue();
  const second = await runScheduled(env, Date.now());
  expect(second.waiting).toEqual({ delivered: 0, waiting: 1 });
  expect(await pokesReceived()).toBe(2);
  const [again] = await store.dueMessages(at(86_400_000), 10);
  expect(again?.attempts).toBe(2);
  expect(Date.parse(again?.nextTryAt ?? "")).toBeGreaterThan(Date.parse(held?.nextTryAt ?? ""));

  // The app is back: delivered, with the same webhook ID as every attempt before, and forgotten.
  await makeDue();
  const third = await runScheduled(env, Date.now());
  expect(third.waiting).toEqual({ delivered: 1, waiting: 0 });
  const webhooks = (await received(APP)).filter((request) => request.path === "/webhooks");
  expect(webhooks.map((request) => [request.body?.["id"], request.signature])).toEqual([
    ["d1", "ok"],
    ["d1", "ok"],
    ["d1", "ok"],
  ]);
  expect(await store.countMessages()).toEqual({ waiting: 0, since: null });
  expect((await runScheduled(env, Date.now())).waiting).toEqual({ delivered: 0, waiting: 0 });
});

test("a waiting message with nobody to go to is released", async () => {
  await deadLetters([{ ...poke("d1"), app: "app-gone" }]);
  expect((await runScheduled(env, Date.now())).waiting).toEqual({ delivered: 1, waiting: 0 });
});

test("a message sent to the real dead-letter queue reaches the database through the consumer", async () => {
  await env.WEBHOOK_DLQ.send(poke("real-1"));
  const store = await testStore();
  const deadline = Date.now() + 8000;
  while ((await store.countMessages()).waiting !== 1) {
    if (Date.now() > deadline) throw new Error("The dead letter was not kept");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const [held] = await store.dueMessages(at(1000), 10);
  expect(held?.body).toEqual(poke("real-1"));
});

test("the middleware and the app report how many records they hold for retry", async () => {
  const since = at(-7_200_000);
  const reportedAt = at(-1000);
  const fromGate = await callJson(WAITING, {
    gate: APP,
    body: { waiting: 3, since, reportedAt },
  });
  expect(fromGate.status).toBe(200);
  // Core knows from the token who reports.
  expect(v.parse(WaitingReportResponseSchema, fromGate.body)).toEqual({
    source: "gate",
    waiting: 3,
    since,
    reportedAt,
  });
  const fromApp = await callJson(WAITING, {
    as: APP,
    body: { waiting: 0, since: null, reportedAt },
  });
  expect(v.parse(WaitingReportResponseSchema, fromApp.body)).toMatchObject({
    source: "app",
    waiting: 0,
    since: null,
  });

  // A report counted before the one core holds changes nothing; a later one replaces it.
  const older = await callJson(WAITING, {
    gate: APP,
    body: { waiting: 9, since, reportedAt: at(-60_000) },
  });
  expect(v.parse(WaitingReportResponseSchema, older.body)).toMatchObject({
    waiting: 3,
    reportedAt,
  });
  const later = at();
  const newer = await callJson(WAITING, {
    gate: APP,
    body: { waiting: 1, since, reportedAt: later },
  });
  expect(v.parse(WaitingReportResponseSchema, newer.body)).toMatchObject({
    waiting: 1,
    reportedAt: later,
  });

  const status = await callAdmin<WaitingStatus>("/waiting");
  expect(status.body.core).toEqual({ waiting: 0, since: null });
  expect(
    status.body.reports.map((report) => [report.app, report.source, report.waiting, report.since]),
  ).toEqual([
    [APP, "app", 0, null],
    [APP, "gate", 1, since],
  ]);
});

test("a waiting report is strict, names no party, and comes from the site's own Workers", async () => {
  const reportedAt = at();
  for (const body of [
    // `since` is null exactly when nothing waits.
    { waiting: 0, since: at(-1000), reportedAt },
    { waiting: 2, since: null, reportedAt },
    { waiting: -1, since: null, reportedAt },
    { waiting: 1, since: at(-1000), reportedAt, subjects: [`person:${APP}/u1`] },
    { waiting: 1, since: at(-1000) },
  ]) {
    expect((await callJson(WAITING, { gate: APP, body })).status, JSON.stringify(body)).toBe(400);
  }
  const body = { waiting: 0, since: null, reportedAt };
  expect((await callJson(WAITING, { body })).status).toBe(401);
  await registerApp("app-b");
  expect((await callJson(WAITING, { gate: "app-b", body })).status).toBe(403);
  expect((await callAdmin<WaitingStatus>("/waiting")).body.reports).toEqual([]);
});
