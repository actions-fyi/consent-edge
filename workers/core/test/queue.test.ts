import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { SIGNATURE_HEADER, verifySignedRequest, WebhookSchema } from "@consentedge/schema";
import type { Jwks } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import { defaultDeps } from "../src/deps.ts";
import { handleQueue, retryDelaySeconds } from "../src/queue.ts";
import { enqueueWebhook, type QueueMessage } from "../src/webhooks/messages.ts";
import {
  clearRecords,
  controlApp,
  ORIGIN,
  received,
  registerApp,
  testStore,
  waitForReceived,
} from "./support/harness.ts";

const APP = "app-hooks";
const POKE: QueueMessage = {
  kind: "webhook",
  app: APP,
  id: "delivery-1",
  origin: ORIGIN,
  webhook: { type: "sync.poke", subjects: [`person:${APP}/u1`] },
};

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test/` });
});

/** Runs the consumer on messages, with what the app answers, and reports how each was settled. */
async function consume(
  bodies: unknown[],
  answer: (request: Request) => Response | Promise<Response> = () =>
    new Response(null, { status: 204 }),
  variables: Partial<Env> = {},
  attempts = 1,
) {
  const sent: { request: Request; body: string }[] = [];
  const batch = createMessageBatch(
    "consentedge-webhooks",
    bodies.map((body, index) => ({ id: `m${index}`, timestamp: new Date(), attempts, body })),
  );
  const ctx = createExecutionContext();
  await handleQueue(batch, { ...env, ...variables }, ctx, {
    ...defaultDeps(),
    send: async (request) => {
      sent.push({ request: request.clone(), body: await request.clone().text() });
      return answer(request);
    },
  });
  const result = await getQueueResult(batch, ctx);
  return { sent, result };
}

test("the bindings core declares are present", () => {
  expect(env.DB).toBeDefined();
  expect(env.CACHE).toBeDefined();
  expect(env.ARCHIVE).toBeDefined();
  expect(env.WEBHOOK_QUEUE).toBeDefined();
  expect(env.WEBHOOK_DLQ).toBeDefined();
  expect(env.MIGRATION_LOCK).toBeDefined();
});

test("a webhook is a signed POST the app can verify against core's published keys", async () => {
  const { sent, result } = await consume([POKE]);
  expect(result.explicitAcks).toEqual(["m0"]);
  expect(result.retryMessages).toEqual([]);
  expect(sent).toHaveLength(1);
  const { request, body } = sent[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe(`https://${APP}.test/webhooks`);
  expect(request.headers.get("consentedge-protocol")).toBe("0");
  expect(request.headers.get("content-type")).toBe("application/json");

  const webhook = v.parse(WebhookSchema, JSON.parse(body));
  expect(webhook).toMatchObject({
    v: 0,
    id: "delivery-1",
    type: "sync.poke",
    subjects: [`person:${APP}/u1`],
  });
  expect(Math.abs(Date.parse(webhook.sentAt) - Date.now())).toBeLessThan(5000);

  // The app's side: fetch core's key set, verify signature, method, URL, body, issuer, audience.
  const jwks = (await (
    await exports.default.fetch(`${ORIGIN}/.well-known/jwks.json`)
  ).json()) as Jwks;
  const signature = request.headers.get(SIGNATURE_HEADER);
  const claims = await verifySignedRequest(
    { method: "POST", url: request.url, body, signature },
    jwks,
    { issuer: ORIGIN, audience: APP },
  );
  expect(claims.jti).toBeTruthy();
  await expect(
    verifySignedRequest({ method: "POST", url: request.url, body: `${body} `, signature }, jwks),
  ).rejects.toMatchObject({ code: "request_mismatch" });
  await expect(
    verifySignedRequest({ method: "POST", url: request.url, body, signature }, jwks, {
      audience: "app-b",
    }),
  ).rejects.toMatchObject({ code: "wrong_audience" });
  // No address or agent of anyone travels with it.
  expect([...request.headers.keys()].toSorted()).toEqual([
    "accept",
    "consentedge-protocol",
    "consentedge-signature",
    "content-type",
  ]);
});

test("a delivery the app does not take is retried, each message on its own", async () => {
  const other: QueueMessage = { ...POKE, id: "delivery-2" };
  let calls = 0;
  const { sent, result } = await consume(
    [POKE, other],
    () => new Response(null, { status: calls++ === 0 ? 503 : 204 }),
  );
  expect(sent).toHaveLength(2);
  expect(result.explicitAcks).toEqual(["m1"]);
  // The delay asked for is `retryDelaySeconds(attempts)`; the test harness does not report it.
  expect(result.retryMessages.map((message) => message.msgId)).toEqual(["m0"]);
  expect(result.retryBatch.retry).toBe(false);

  const later = await consume([POKE], () => new Response("no", { status: 500 }), {}, 4);
  expect(later.result.retryMessages).toHaveLength(1);
  // The same ID on every attempt, so the app can ignore a repeat.
  expect(JSON.parse(later.sent[0]!.body).id).toBe("delivery-1");

  const unreachable = await consume([POKE], () => {
    throw new TypeError("network");
  });
  expect(unreachable.result.retryMessages).toHaveLength(1);
  // A redirect is not a success.
  const redirected = await consume(
    [POKE],
    () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }),
  );
  expect(redirected.result.retryMessages).toHaveLength(1);
});

test("the retry delay doubles from 30 seconds up to an hour", () => {
  expect([1, 2, 3, 4, 8, 9, 50].map(retryDelaySeconds)).toEqual([
    30, 60, 120, 240, 3600, 3600, 3600,
  ]);
});

test("messages nobody can receive are settled instead of retried forever", async () => {
  await registerApp("app-b");
  const { sent, result } = await consume([
    { ...POKE, app: "gone" },
    // Registered, but it declared no base URL.
    { ...POKE, app: "app-b" },
    { ...POKE, webhook: { type: "sync.poke", subjects: ["not a subject"] } },
    { kind: "something.else" },
    "garbage",
    { kind: "request.dispatch", request: "unknown" },
  ]);
  expect(sent).toEqual([]);
  expect(result.explicitAcks).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
  expect(result.retryMessages).toEqual([]);
});

test("without an origin core cannot sign: the message waits for CORE_ORIGIN to be set", async () => {
  const { origin: _origin, ...unsigned } = POKE as QueueMessage & { origin?: string };
  const waiting = await consume([unsigned], undefined, { CORE_ORIGIN: "" });
  expect(waiting.sent).toEqual([]);
  expect(waiting.result.retryMessages).toHaveLength(1);
  const configured = await consume([unsigned], undefined, {
    CORE_ORIGIN: "https://consent.example/",
  });
  expect(configured.result.explicitAcks).toEqual(["m0"]);
  const jwks = (await (
    await exports.default.fetch(`${ORIGIN}/.well-known/jwks.json`)
  ).json()) as Jwks;
  const { request, body } = configured.sent[0]!;
  await verifySignedRequest(
    { method: "POST", url: request.url, body, signature: request.headers.get(SIGNATURE_HEADER) },
    jwks,
    { issuer: "https://consent.example" },
  );
});

test("an enqueued webhook travels through the queue to the app, which finds the signature in order", async () => {
  await enqueueWebhook(
    env.WEBHOOK_QUEUE,
    APP,
    { type: "sync.poke", subjects: [`person:${APP}/u1`] },
    ORIGIN,
  );
  const delivered = await waitForReceived(APP, (request) => request.path === "/webhooks");
  expect(delivered).toMatchObject({
    method: "POST",
    signature: "ok",
    body: { type: "sync.poke", v: 0 },
  });
  // Delivered once.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await received(APP)).toHaveLength(1);
});

const NOTIFY: QueueMessage = {
  kind: "notify",
  notification: {
    type: "policy.pending",
    app: APP,
    number: 3,
    root: `sha256:${"a".repeat(64)}` as never,
    tier: "breaking",
  },
};

test("a notification goes to the notifier plugins; one that fails is tried again", async () => {
  // Without a configured URL the built-in notifier does nothing, and the message is settled.
  const silent = await consume([NOTIFY]);
  expect(silent.sent).toEqual([]);
  expect(silent.result.explicitAcks).toEqual(["m0"]);

  const store = await testStore();
  await store.putSetting(
    "plugin_config",
    { "core.notify-webhook": { url: "https://notify.example/hook" } },
    new Date().toISOString(),
  );
  const delivered = await consume([NOTIFY]);
  expect(delivered.result.explicitAcks).toEqual(["m0"]);
  expect(delivered.sent).toHaveLength(1);
  expect(delivered.sent[0]?.request.url).toBe("https://notify.example/hook");
  expect(delivered.sent[0]?.request.method).toBe("POST");
  // Identifiers only: nothing about a person, and nothing of the policy's text.
  expect(JSON.parse(delivered.sent[0]!.body)).toEqual(NOTIFY.notification);

  const refused = await consume([NOTIFY], () => new Response("busy", { status: 503 }));
  expect(refused.result.retryMessages.map((message) => message.msgId)).toEqual(["m0"]);
  const unreachable = await consume([NOTIFY], () => {
    throw new TypeError("network");
  });
  expect(unreachable.result.retryMessages).toHaveLength(1);

  // A notification needs no origin: nothing is signed for a notifier.
  const noOrigin = await consume([NOTIFY], undefined, { CORE_ORIGIN: "" });
  expect(noOrigin.result.explicitAcks).toEqual(["m0"]);
});

test("a poke for the middleware is a signed POST to the poke path of the app's site", async () => {
  const message: QueueMessage = {
    kind: "gate.poke",
    app: APP,
    id: "poke-1",
    origin: ORIGIN,
    subjects: [`person:${APP}/u1`],
  };
  const { sent, result } = await consume([message]);
  expect(result.explicitAcks).toEqual(["m0"]);
  expect(sent).toHaveLength(1);
  const { request, body } = sent[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe(`https://${APP}.test/.well-known/consentedge/poke`);
  expect(v.parse(WebhookSchema, JSON.parse(body))).toMatchObject({
    id: "poke-1",
    type: "sync.poke",
    subjects: [`person:${APP}/u1`],
  });
  // The middleware's side: core's key set, this URL and body, the app slug as audience.
  const jwks = (await (
    await exports.default.fetch(`${ORIGIN}/.well-known/jwks.json`)
  ).json()) as Jwks;
  await verifySignedRequest(
    { method: "POST", url: request.url, body, signature: request.headers.get(SIGNATURE_HEADER) },
    jwks,
    { issuer: ORIGIN, audience: APP },
  );

  // A middleware that does not take it is tried again; an app without a site gets none.
  const refused = await consume([message], () => new Response(null, { status: 503 }));
  expect(refused.result.retryMessages).toHaveLength(1);
  await registerApp("app-b", undefined, { gateOrigin: null });
  const none = await consume([
    { ...message, app: "app-b" },
    { ...message, subjects: ["nobody"] },
  ]);
  expect(none.sent).toEqual([]);
  expect(none.result.explicitAcks).toEqual(["m0", "m1"]);
});
