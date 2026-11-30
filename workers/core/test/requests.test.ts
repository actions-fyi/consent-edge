import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { RequestCreatedWebhookSchema } from "@consentedge/schema";
import type { Problem, StoredEvent } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import { defaultDeps } from "../src/deps.ts";
import { handleQueue } from "../src/queue.ts";
import { oneMonthAfter } from "../src/requests/deadline.ts";
import type { RequestView } from "../src/requests/service.ts";
import {
  callAdmin,
  callJson,
  callUser,
  clearRecords,
  controlApp,
  ORIGIN,
  received,
  registerApp,
  testStore,
  userSession,
  waitForReceived,
  type Identity,
} from "./support/harness.ts";
import { runScheduled } from "../src/scheduled.ts";
import { inForce, setUp } from "./support/fixtures.ts";

const APP = "app-requests";
const PERSON = `person:${APP}/u1`;
const U1: Identity = { app: APP, user: "u1" };

type Refusal = Problem & Record<string, unknown>;
type RequestBody = { request: RequestView };

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerFullApp(APP);
  await setUp();
  await inForce(APP);
});

/** Registers the app with its endpoints. */
function registerFullApp(app: string): Promise<void> {
  return registerApp(app, undefined, { baseUrl: `https://${app}.test` });
}

/** One run of the scheduled work. */
function schedule() {
  return runScheduled(env, Date.now());
}

async function file(body: Record<string, unknown> = { kind: "export" }, identity = U1) {
  const session = await userSession(identity);
  const response = await callUser<RequestBody & Refusal>("/requests", session, { body });
  return { session, ...response };
}

async function stored(id: string) {
  const request = await (await testStore()).getRequest(id);
  if (!request) throw new Error("No such request");
  return request;
}

async function waitForStatus(id: string, status: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while ((await stored(id)).status !== status) {
    if (Date.now() > deadline) throw new Error(`The request did not become ${status}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Matches the hand-over of one request. Deliveries are asynchronous, so one from the test before
 * may arrive during the next: every expectation names the request it is about.
 */
function about(request: string, path: string) {
  return (r: { path: string; body: Record<string, unknown> | null }): boolean =>
    r.path === path && r.body?.["request"] === request;
}

async function eventsOf(subject: string): Promise<StoredEvent[]> {
  return (await testStore()).subjectEvents(APP, subject);
}

test("the deadline is one calendar month ahead, never more", () => {
  expect(oneMonthAfter(Date.parse("2026-11-29T10:00:00.000Z"))).toBe("2026-12-29T10:00:00.000Z");
  expect(oneMonthAfter(Date.parse("2026-12-15T23:59:59.999Z"))).toBe("2027-01-15T23:59:59.999Z");
  expect(oneMonthAfter(Date.parse("2027-01-31T08:00:00.000Z"))).toBe("2027-02-28T08:00:00.000Z");
  expect(oneMonthAfter(Date.parse("2028-01-30T08:00:00.000Z"))).toBe("2028-02-29T08:00:00.000Z");
  expect(oneMonthAfter(Date.parse("2027-03-31T08:00:00.000Z"))).toBe("2027-04-30T08:00:00.000Z");
});

test("an export request is recorded with its deadline, handed to the app and followed to completion", async () => {
  const before = Date.now();
  const { status, body, session } = await file();
  expect(status).toBe(201);
  const { request } = body;
  expect(request).toMatchObject({
    app: APP,
    subject: PERSON,
    kind: "export",
    declaration: null,
    status: "pending",
    overdue: false,
    appRequestId: null,
  });
  expect(request.id).toMatch(/^[0-9a-f]{32}$/);
  expect(request.deadline).toBe(oneMonthAfter(Date.parse(request.createdAt)));
  expect(Date.parse(request.createdAt)).toBeGreaterThanOrEqual(before);

  // Core recorded the request as an event of its own.
  expect(await eventsOf(PERSON)).toEqual([
    expect.objectContaining({
      id: request.event,
      type: "request_export",
      subject: PERSON,
      actor: PERSON,
      request: request.id,
      deadline: request.deadline,
      origin: "core",
    }),
  ]);

  // The app is handed the request, with core's signature, and told by webhook.
  const handed = await waitForReceived(APP, about(request.id, "/export"));
  expect(handed).toMatchObject({
    method: "POST",
    signature: "ok",
    body: { request: request.id, subject: PERSON, deadline: request.deadline },
  });
  const webhook = await waitForReceived(
    APP,
    (r) => r.body?.["type"] === "request.created" && r.body["request"] === request.id,
  );
  expect(webhook.signature).toBe("ok");
  expect(v.is(RequestCreatedWebhookSchema, webhook.body)).toBe(true);
  expect(webhook.body).toMatchObject({ request: request.id, kind: "export", subject: PERSON });
  await waitForStatus(request.id, "in_progress");
  expect(await stored(request.id)).toMatchObject({ appRequestId: `job-${request.id}` });

  // While the app works, the user sees the request in progress.
  const pending = await callUser<RequestBody>(`/requests/${request.id}`, session);
  expect(pending.body.request).toMatchObject({ status: "in_progress", overdue: false });
  expect(pending.body.request.download).toBeUndefined();
  expect((await schedule()).requestsChanged).toBe(0);

  // The app finishes. Core learns of it at its next poll and records the completion.
  const completedAt = new Date().toISOString();
  const download = { url: "https://app-requests.test/downloads/abc", expiresAt: request.deadline };
  await controlApp(APP, {
    statuses: {
      [`job-${request.id}`]: {
        id: `job-${request.id}`,
        kind: "export",
        status: "completed",
        completedAt,
        download,
      },
    },
  });
  expect((await schedule()).requestsChanged).toBe(1);
  const done = await stored(request.id);
  expect(done).toMatchObject({ status: "completed", completedAt });
  const events = await eventsOf(PERSON);
  expect(events.map((event) => event.type)).toEqual(["request_export", "request_completed"]);
  expect(events[1]).toMatchObject({
    id: done.completionEvent,
    request: request.id,
    subject: PERSON,
    occurredAt: completedAt,
    origin: "core",
  });
  expect(events[1]).not.toHaveProperty("actor");
  // The polls were signed GETs of the app's own ID for the request.
  const polls = (await received(APP)).filter(
    (r) => r.method === "GET" && r.path.endsWith(request.id),
  );
  expect(polls.length).toBeGreaterThanOrEqual(2);
  expect(polls.every((r) => r.signature === "ok" && r.path === `/requests/job-${request.id}`)).toBe(
    true,
  );

  // The user gets the app's download link; core passes it on and keeps no copy.
  const finished = await callUser<RequestBody>(`/requests/${request.id}`, session);
  expect(finished.body.request).toMatchObject({ status: "completed", overdue: false, download });
  const rows = await env.DB.prepare("SELECT * FROM requests").all();
  expect(JSON.stringify(rows.results)).not.toContain("downloads/abc");
  // Completed is final: later polls and reports change nothing.
  expect((await schedule()).requestsChanged).toBe(0);
  expect(await eventsOf(PERSON)).toHaveLength(2);
  const listed = await callUser<{ requests: RequestView[] }>("/requests", session);
  expect(listed.body.requests.map((r) => [r.id, r.status])).toEqual([[request.id, "completed"]]);
});

test("the app may report completion itself instead of being polled", async () => {
  const { body } = await file({ kind: "erasure", declaration: "newsletter" });
  const { request } = body;
  const handed = await waitForReceived(APP, about(request.id, "/erase"));
  expect(handed.body).toMatchObject({ request: request.id, declaration: "newsletter" });
  expect((await eventsOf(PERSON))[0]).toMatchObject({
    type: "request_erasure",
    declaration: "newsletter",
  });
  await waitForStatus(request.id, "in_progress");

  const report = (status: Record<string, unknown>, as: "app-requests" | "app-b" = APP) =>
    callJson<Refusal>(`/v1/requests/${request.id}/status`, {
      as,
      body: { id: `job-${request.id}`, kind: "erasure", ...status },
    });
  await registerApp("app-b");
  // Another app's report is not this request's; a malformed one is refused; no token, no report.
  expect((await report({ status: "completed" }, "app-b")).status).toBe(404);
  expect((await report({ status: "done" })).status).toBe(400);
  expect(
    (await callJson(`/v1/requests/${request.id}/status`, { body: { status: "completed" } })).status,
  ).toBe(401);
  expect(
    (
      await callJson("/v1/requests/unknown/status", {
        as: APP,
        body: { id: "x", kind: "erasure", status: "completed" },
      })
    ).status,
  ).toBe(404);

  const failed = await report({ status: "failed" });
  expect(failed.body).toMatchObject({ id: request.id, status: "failed" });
  expect(await eventsOf(PERSON)).toHaveLength(1);

  const completedAt = new Date().toISOString();
  const completed = await report({ status: "completed", completedAt });
  expect(completed.status).toBe(200);
  expect(completed.body).toMatchObject({ status: "completed", completedAt });
  // Reporting twice records one completion.
  await report({ status: "completed", completedAt });
  await report({ status: "failed" });
  expect((await eventsOf(PERSON)).map((event) => event.type)).toEqual([
    "request_erasure",
    "request_completed",
  ]);
  expect(await stored(request.id)).toMatchObject({ status: "completed" });
  // The app is poked to sync the completion event.
  const poke = await waitForReceived(
    APP,
    (r) => r.body?.["type"] === "sync.poke" && JSON.stringify(r.body["subjects"]).includes(PERSON),
  );
  expect(poke).toMatchObject({ signature: "ok", body: { subjects: [PERSON] } });

  // A completion time from before the request, or from the future, is not taken at face value.
  const second = (await file({ kind: "export" })).body.request;
  await waitForStatus(second.id, "in_progress");
  const early = await callJson<{ completedAt: string }>(`/v1/requests/${second.id}/status`, {
    as: APP,
    body: {
      id: `job-${second.id}`,
      kind: "export",
      status: "completed",
      completedAt: "2020-01-01T00:00:00.000Z",
    },
  });
  expect(early.body.completedAt >= second.createdAt).toBe(true);
});

test("who may file what", async () => {
  const refused = async (body: Record<string, unknown>, identity: Identity = U1) => {
    const response = await file(body, identity);
    return [response.status, response.body["code"]];
  };
  expect(await refused({ kind: "export" }, { ...U1, authority: ["consent.manage"] })).toEqual([
    403,
    "missing_authority",
  ]);
  expect(await refused({ kind: "export" }, { ...U1, subject: `person:${APP}/u2` })).toEqual([
    403,
    "not_the_data_subject",
  ]);
  expect(await refused({ kind: "export" }, { ...U1, subject: "device:d1" })).toEqual([
    403,
    "device_subject",
  ]);
  expect((await refused({ kind: "export", declaration: "newsletter" }))[0]).toBe(400);
  expect((await refused({ kind: "copy" }))[0]).toBe(400);
  expect((await refused({ kind: "erasure", reason: "because" }))[0]).toBe(400);
  expect(await eventsOf(PERSON)).toEqual([]);

  // A representative asks for the organisation's data.
  const org = `org:${APP}/acme`;
  const filed = await file({ kind: "export" }, { ...U1, subject: org });
  expect(filed.status).toBe(201);
  expect(filed.body.request.subject).toBe(org);

  // A request is visible to its subject only.
  const other = await userSession({ app: APP, user: "u2" });
  expect((await callUser(`/requests/${filed.body.request.id}`, other)).status).toBe(404);
  expect((await callUser<{ requests: unknown[] }>("/requests", other)).body.requests).toEqual([]);
});

test("overdue requests are surfaced to the administrator and to the user", async () => {
  const store = await testStore();
  const old = Date.now() - 40 * 86_400_000;
  await store.createRequest({
    id: "old-request",
    app: APP,
    subject: PERSON,
    kind: "export",
    declaration: null,
    deadline: oneMonthAfter(old),
    event: null,
    createdAt: new Date(old).toISOString(),
  });
  // A second export while the first is open is refused; another kind of request is not.
  const again = await file();
  expect([again.status, again.body["code"], again.body["request"]]).toEqual([
    409,
    "request_open",
    "old-request",
  ]);
  const fresh = (await file({ kind: "erasure" })).body.request;

  const all = await callAdmin<{ requests: RequestView[]; overdue: number }>("/requests");
  expect(all.body.overdue).toBe(1);
  // Sorted by deadline: the overdue one comes first.
  expect(all.body.requests.map((r) => [r.id, r.overdue])).toEqual([
    ["old-request", true],
    [fresh.id, false],
  ]);
  const overdue = await callAdmin<{ requests: RequestView[] }>("/requests?overdue=1");
  expect(overdue.body.requests.map((r) => r.id)).toEqual(["old-request"]);
  expect(
    (await callAdmin<{ requests: unknown[] }>(`/requests?app=${APP}&open=1`)).body.requests,
  ).toHaveLength(2);
  expect((await callAdmin<{ requests: unknown[] }>("/requests?app=other")).body.requests).toEqual(
    [],
  );
  expect((await callAdmin("/requests?status=lost")).status).toBe(400);
  expect((await callAdmin<RequestBody>("/requests/old-request")).body.request).toMatchObject({
    overdue: true,
  });
  expect((await callAdmin("/requests/none")).status).toBe(404);

  const mine = await callUser<{ requests: RequestView[] }>("/requests", await userSession(U1));
  expect(mine.body.requests.find((r) => r.id === "old-request")?.overdue).toBe(true);

  // Completed, it is overdue no more.
  const completed = await callAdmin<RequestBody>("/requests/old-request/complete", {
    method: "POST",
  });
  expect(completed.body.request).toMatchObject({ status: "completed", overdue: false });
  expect((await callAdmin<{ overdue: number }>("/requests")).body.overdue).toBe(0);
  expect(
    (await callAdmin<{ requests: unknown[] }>("/requests?status=completed")).body.requests,
  ).toHaveLength(1);
});

test("an app without endpoints leaves the request to the deployer, who completes it by hand", async () => {
  await registerApp(APP);
  const { request } = (await file()).body;
  // Give the queue the time to try.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await stored(request.id)).toMatchObject({ status: "pending", appRequestId: null });
  // Nothing about this request reached the app (other tests' deliveries may still trickle in).
  expect(JSON.stringify(await received(APP))).not.toContain(request.id);

  const completed = await callAdmin<RequestBody>(`/requests/${request.id}/complete`, {
    method: "POST",
  });
  expect(completed.status).toBe(200);
  expect(completed.body.request).toMatchObject({ status: "completed" });
  expect((await eventsOf(PERSON)).map((event) => event.type)).toEqual([
    "request_export",
    "request_completed",
  ]);
  expect((await callAdmin(`/requests/${request.id}/retry`, { method: "POST" })).status).toBe(409);
});

test("a hand-over the app refuses is retried, and a failed request can be handed over again", async () => {
  await registerApp(APP);
  const { request } = (await file()).body;
  await registerFullApp(APP);
  const dispatch = async (answer: () => Response) => {
    const batch = createMessageBatch("consentedge-webhooks", [
      {
        id: "m0",
        timestamp: new Date(),
        attempts: 1,
        body: { kind: "request.dispatch", request: request.id, origin: ORIGIN },
      },
    ]);
    const ctx = createExecutionContext();
    await handleQueue(batch, env, ctx, { ...defaultDeps(), send: async () => answer() });
    return getQueueResult(batch, ctx);
  };
  for (const answer of [
    () => new Response("down", { status: 503 }),
    () => Response.json({ unexpected: true }),
    () => new Response("not json"),
  ]) {
    const result = await dispatch(answer);
    expect(result.retryMessages.map((m) => m.msgId)).toEqual(["m0"]);
    expect(await stored(request.id)).toMatchObject({ status: "pending" });
  }
  const accepted = await dispatch(() => Response.json({ id: "their-id" }));
  expect(accepted.explicitAcks).toEqual(["m0"]);
  expect(await stored(request.id)).toMatchObject({
    status: "in_progress",
    appRequestId: "their-id",
  });
  // A second hand-over of the same request does nothing.
  let called = false;
  await dispatch(() => {
    called = true;
    return Response.json({ id: "again" });
  });
  expect(called).toBe(false);

  // The app reports failure. The administrator has it handed over once more.
  await callJson(`/v1/requests/${request.id}/status`, {
    as: APP,
    body: { id: "their-id", kind: "export", status: "failed" },
  });
  await controlApp(APP, { reset: true });
  const retried = await callAdmin<RequestBody>(`/requests/${request.id}/retry`, { method: "POST" });
  expect(retried.status).toBe(202);
  await waitForReceived(APP, about(request.id, "/export"));
  await waitForStatus(request.id, "in_progress");
});
