import {
  DeletionTaskDoneWebhookSchema,
  deletionTaskId,
  DeletionTasksListResponseSchema,
  DeletionTasksResponseSchema,
  RequestStatusReportResponseSchema,
} from "@consentedge/schema";
import type { DeletionTaskInput, Problem, StoredEvent } from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import * as v from "valibot";
import { runScheduled } from "../src/scheduled.ts";
import type { AdminDeletionTasks } from "../src/admin/types.ts";
import type { PortalRequestView, WithdrawalView } from "../src/user/types.ts";
import { at, consent, inForce, privacyMd, setUp } from "./support/fixtures.ts";
import {
  adminToken,
  callAdmin,
  callJson,
  callUser,
  clearRecords,
  controlApp,
  OTHER_ADMIN,
  received,
  registerApp,
  testStore,
  userSession,
  waitForReceived,
  type Identity,
} from "./support/harness.ts";

const APP = "app-tasks";
const PERSON = `person:${APP}/u1`;
const U1: Identity = { app: APP, user: "u1" };
const TASKS = `/v1/apps/${APP}/deletion-tasks`;

type Refusal = Problem & Record<string, unknown>;

/** A policy whose `analytics` data goes to a host with user guidance and to a CRM by hand. */
const POLICY = privacyMd(APP, {
  analyticsLines: [
    'deletion: host *.analytics.example = user "Sign in at Example Analytics and delete your profile." https://privacy.analytics.example/delete',
  ],
  newsletterLines: [
    "hosts: api.crm.example",
    'deletion: host api.crm.example = manual "Delete the contact in the CRM by its reference."',
  ],
});

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  await registerApp("app-b");
  await setUp();
  await inForce(APP, POLICY);
});

/** A deletion task as the app makes it from a holding. */
function task(more: Partial<DeletionTaskInput> = {}): DeletionTaskInput {
  return {
    v: 0,
    app: APP,
    subject: PERSON,
    declaration: "newsletter",
    target: { kind: "host", name: "api.crm.example" },
    ref: "contact-8841",
    instructions: "Delete the contact in the CRM by its reference.",
    cause: "withdrawal",
    createdAt: at(-1000),
    ...more,
  };
}

async function send(tasks: unknown[], as: { as: typeof APP } | { gate: typeof APP } = { as: APP }) {
  return callJson<Record<string, unknown>>(TASKS, { ...as, body: { tasks } });
}

/** Marks a task done as the privacy contact (or as `email`). */
function done(id: string, email?: string) {
  return callAdmin<Record<string, unknown>>(
    `/apps/${APP}/deletion-tasks/${encodeURIComponent(id)}/done`,
    { method: "POST", body: {}, ...(email === undefined ? {} : { email }) },
  );
}

async function eventsOf(subject: string): Promise<StoredEvent[]> {
  return (await testStore()).subjectEvents(APP, subject);
}

/** Files an erasure in the portal and waits until the app accepted it. */
async function erasure(): Promise<{ id: string; session: string }> {
  const session = await userSession(U1);
  const filed = await callUser<{ request: PortalRequestView }>("/requests", session, {
    body: { kind: "erasure" },
  });
  expect(filed.status).toBe(201);
  const { id } = filed.body.request;
  const deadline = Date.now() + 8000;
  for (;;) {
    const request = await (await testStore()).getRequest(id);
    if (request?.status === "in_progress") break;
    if (Date.now() > deadline) throw new Error("The request was not handed over");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { id, session };
}

/** The app reports where its part of a request stands. */
async function report(id: string, body: Record<string, unknown>) {
  const response = await callJson(`/v1/requests/${id}/status`, {
    as: APP,
    body: { id: `job-${id}`, kind: "erasure", ...body },
  });
  expect(response.status).toBe(200);
  return v.parse(RequestStatusReportResponseSchema, response.body);
}

test("the app sends deletion tasks; core stores each once and lists them oldest first", async () => {
  const first = task({ createdAt: at(-3000) });
  const second = task({ ref: "contact-8842", createdAt: at(-2000) });
  const sent = await send([second, first]);
  expect(sent.status).toBe(200);
  const { results } = v.parse(DeletionTasksResponseSchema, sent.body);
  // Core computes the IDs: the hash of the task.
  expect(results).toEqual([
    { id: await deletionTaskId(second), status: "stored" },
    { id: await deletionTaskId(first), status: "stored" },
  ]);
  // Sending a task again changes nothing.
  const again = v.parse(DeletionTasksResponseSchema, (await send([first, first])).body);
  expect(again.results.map((result) => result.status)).toEqual(["duplicate", "duplicate"]);

  const listed = await callJson(TASKS, { as: APP });
  expect(listed.status).toBe(200);
  const page = v.parse(DeletionTasksListResponseSchema, listed.body);
  expect(page.next).toBeNull();
  expect(page.tasks.map((entry) => [entry.task.ref, entry.status, entry.doneAt])).toEqual([
    ["contact-8841", "open", null],
    ["contact-8842", "open", null],
  ]);
  expect(page.tasks[0]?.task).toEqual(first);
  // The answer carries nothing but the task: not who marks it done, nor when core took it.
  expect(Object.keys(page.tasks[0] ?? {}).toSorted()).toEqual(["doneAt", "id", "status", "task"]);

  const narrowed = async (query: string) =>
    v.parse(
      DeletionTasksListResponseSchema,
      (await callJson(`${TASKS}?${query}`, { as: APP })).body,
    ).tasks.length;
  expect(await narrowed("status=done")).toBe(0);
  expect(await narrowed("status=open")).toBe(2);
  expect(await narrowed(`subject=${encodeURIComponent(PERSON)}`)).toBe(2);
  expect(await narrowed(`subject=${encodeURIComponent(`person:${APP}/u2`)}`)).toBe(0);
  expect((await callJson(`${TASKS}?status=lost`, { as: APP })).status).toBe(400);
});

test("a task of another app, or of a request core does not know, is rejected; the others are stored", async () => {
  const unknownRequest = task({ cause: "erasure", request: "0123456789abcdef0123456789abcdef" });
  const foreignSubject = task({ subject: "person:app-b/u1" });
  const foreignApp = task({ app: "app-b", subject: "person:app-b/u1" });
  const good = task();
  const sent = await send([unknownRequest, foreignSubject, foreignApp, good]);
  expect(sent.status).toBe(200);
  expect(
    v
      .parse(DeletionTasksResponseSchema, sent.body)
      .results.map((result) => [result.status, "reason" in result ? result.reason : null]),
  ).toEqual([
    ["rejected", "unknown_request"],
    ["rejected", "foreign_app"],
    ["rejected", "foreign_app"],
    ["stored", null],
  ]);
  expect((await (await testStore()).countDeletionTasks({ app: APP })).total).toBe(1);
});

test("only the app's server sends tasks, and the body is strict", async () => {
  expect((await send([task()], { gate: APP })).status).toBe(403);
  expect((await callJson(TASKS, { body: { tasks: [task()] } })).status).toBe(401);
  expect(
    (await callJson(`/v1/apps/app-b/deletion-tasks`, { as: APP, body: { tasks: [task()] } }))
      .status,
  ).toBe(403);
  for (const tasks of [
    [],
    [{ ...task(), note: "free text" }],
    [{ ...task(), value: "the data itself" }],
    // A task names a request exactly when its cause is an erasure.
    [task({ cause: "erasure" })],
    [task({ request: "0123456789abcdef0123456789abcdef" })],
    [task({ ref: "" })],
    [task({ target: { kind: "host", name: "API.CRM.example" } })],
  ]) {
    const refused = await send(tasks);
    expect(refused.status, JSON.stringify(tasks)).toBe(400);
    // A problem document names paths, never what was received.
    expect(JSON.stringify(refused.body)).not.toContain("the data itself");
  }
  expect((await (await testStore()).countDeletionTasks()).total).toBe(0);
});

test("the listing is paged with a cursor", async () => {
  const store = await testStore();
  const many = await Promise.all(
    Array.from({ length: 501 }, async (_, index) => {
      const each = task({
        ref: `row-${String(index).padStart(4, "0")}`,
        createdAt: at(-600_000 + index * 1000),
      });
      return { id: await deletionTaskId(each), task: v.parse(v.any(), each) };
    }),
  );
  await store.addDeletionTasks(APP, many, at());
  const first = v.parse(DeletionTasksListResponseSchema, (await callJson(TASKS, { as: APP })).body);
  expect(first.tasks).toHaveLength(500);
  expect(first.next).not.toBeNull();
  const second = v.parse(
    DeletionTasksListResponseSchema,
    (await callJson(`${TASKS}?cursor=${encodeURIComponent(first.next ?? "")}`, { as: APP })).body,
  );
  expect(second.tasks.map((entry) => entry.task.ref)).toEqual(["row-0500"]);
  expect(second.next).toBeNull();
  expect((await callJson(`${TASKS}?cursor=nonsense`, { as: APP })).status).toBe(400);
});

test("the privacy contact sees the tasks and marks them done; the app is told and drops the holding", async () => {
  const one = task();
  const id = await deletionTaskId(one);
  await send([one, task({ ref: "contact-8842", createdAt: at(-500) })]);

  // Every administrator sees the tasks; only the privacy contact of the app may decide.
  const seen = await callAdmin<AdminDeletionTasks>(`/deletion-tasks?app=${APP}&status=open`);
  expect(seen.status).toBe(200);
  expect(seen.body.counts).toMatchObject({ total: 2, open: 2 });
  expect(seen.body.counts.oldestOpen).toBe(one.createdAt);
  expect(seen.body.tasks.map((entry) => [entry.task.ref, entry.mayDecide])).toEqual([
    ["contact-8841", true],
    ["contact-8842", true],
  ]);
  const others = await callAdmin<AdminDeletionTasks>("/deletion-tasks", { email: OTHER_ADMIN });
  expect(others.body.tasks.map((entry) => entry.mayDecide)).toEqual([false, false]);
  const refused = await done(id, OTHER_ADMIN);
  expect([refused.status, refused.body["code"]]).toEqual([403, "not_privacy_contact"]);

  const marked = await done(id);
  expect(marked.status).toBe(200);
  expect(marked.body["task"]).toMatchObject({ id, status: "done", task: one });
  const doneAt = (marked.body["task"] as { doneAt: string }).doneAt;
  expect(Math.abs(Date.parse(doneAt) - Date.now())).toBeLessThan(5000);

  // Core tells the app through the queue: a signed `deletion_task.done`.
  const told = await waitForReceived(
    APP,
    (request) => request.path === "/webhooks" && request.body?.["type"] === "deletion_task.done",
  );
  expect(told.signature).toBe("ok");
  expect(v.parse(DeletionTaskDoneWebhookSchema, told.body)).toMatchObject({
    task: id,
    subject: PERSON,
    declaration: "newsletter",
    target: one.target,
    ref: one.ref,
    doneAt,
  });

  // Doing it again changes nothing, and the app is not told twice.
  const again = await done(id);
  expect(again.body["task"]).toMatchObject({ status: "done", doneAt });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(
    (await received(APP)).filter((request) => request.body?.["type"] === "deletion_task.done"),
  ).toHaveLength(1);

  // The app catches up on what was marked done from the listing.
  const caughtUp = v.parse(
    DeletionTasksListResponseSchema,
    (await callJson(`${TASKS}?status=done`, { as: APP })).body,
  );
  expect(caughtUp.tasks.map((entry) => [entry.id, entry.doneAt])).toEqual([[id, doneAt]]);
  // The admin dashboard also shows who did it.
  const after = await callAdmin<AdminDeletionTasks>(`/deletion-tasks?status=done`);
  expect(after.body.tasks.map((entry) => entry.doneBy)).toEqual(["privacy@example.org"]);
  expect(after.body.counts).toMatchObject({ total: 2, open: 1 });

  expect((await done(`sha256:${"0".repeat(64)}`)).status).toBe(404);
  expect((await done("nonsense")).status).toBe(400);
});

test("the protocol's own routes list for the privacy contact and mark done, from an administrator only", async () => {
  const one = task();
  const id = await deletionTaskId(one);
  await send([one]);
  const path = `${TASKS}/${encodeURIComponent(id)}/done`;
  // Neither the app nor the middleware marks a task done.
  expect((await callJson(path, { as: APP, body: {} })).status).toBe(401);
  expect((await callJson(path, { gate: APP, body: {} })).status).toBe(401);
  // The middleware does not read the list.
  expect((await callJson(TASKS, { gate: APP })).status).toBe(403);
  expect((await callJson(TASKS)).status).toBe(401);
  const headers = { "cf-access-jwt-assertion": await adminToken() };
  const listed = await callJson(TASKS, { headers });
  expect(v.parse(DeletionTasksListResponseSchema, listed.body).tasks).toHaveLength(1);
  const marked = await callJson<Record<string, unknown>>(path, { headers, body: {} });
  expect(marked.status).toBe(200);
  expect(marked.body["task"]).toMatchObject({ id, status: "done" });
});

test("an erasure request is complete only when all its tasks are done", async () => {
  const version = (await (await testStore()).policyInForce(APP))?.version;
  if (!version) throw new Error("No policy in force");
  await consent(APP, version, { subject: PERSON, granted: ["newsletter"] });
  const { id, session } = await erasure();
  const tasks = [
    task({ cause: "erasure", request: id }),
    task({ cause: "erasure", request: id, ref: "contact-8842" }),
  ];
  const ids = await Promise.all(tasks.map((each) => deletionTaskId(each)));
  expect(
    v.parse(DeletionTasksResponseSchema, (await send(tasks)).body).results.map((r) => r.status),
  ).toEqual(["stored", "stored"]);

  // The app's own part is done: its automatic deletion ran and its two tasks were sent.
  const reported = await report(id, { status: "completed", completedAt: at(), tasks: 2 });
  expect(reported).toMatchObject({ id, status: "in_progress", completedAt: null, openTasks: 2 });
  const completions = async () =>
    (await eventsOf(PERSON)).filter((event) => event.type === "request_completed");
  expect(await completions()).toHaveLength(0);
  // The proofs of consent stay until the erasure is complete.
  const consents = (await eventsOf(PERSON)).filter((event) => event.type === "consent");
  expect(
    (
      await (
        await testStore()
      ).proofsOf(
        APP,
        consents.map((e) => e.id),
      )
    ).size,
  ).toBe(1);

  // The user sees that the request waits for manual steps.
  const waiting = await callUser<{ request: PortalRequestView }>(`/requests/${id}`, session);
  expect(waiting.body.request).toMatchObject({
    status: "in_progress",
    tasks: { total: 2, open: 2 },
  });
  // Reporting completion again, or completing by hand, does not get around the tasks.
  expect((await report(id, { status: "completed", tasks: 2 })).status).toBe("in_progress");
  const byHand = await callAdmin<{ request: PortalRequestView }>(`/requests/${id}/complete`, {
    method: "POST",
  });
  expect(byHand.body.request).toMatchObject({ status: "in_progress", tasks: { open: 2 } });

  expect((await done(ids[0] ?? "")).status).toBe(200);
  expect((await report(id, { status: "completed", tasks: 2 })).openTasks).toBe(1);
  expect(await completions()).toHaveLength(0);

  // The last task: core records the completion.
  expect((await done(ids[1] ?? "")).status).toBe(200);
  const stored = await (await testStore()).getRequest(id);
  expect(stored).toMatchObject({ status: "completed" });
  expect(stored?.completedAt).not.toBeNull();
  const [completion] = await completions();
  expect(completion).toMatchObject({ request: id, origin: "core", subject: PERSON });
  expect(stored?.completionEvent).toBe(completion?.id);
  // What a completed erasure of everything removes is removed now.
  expect(
    (
      await (
        await testStore()
      ).proofsOf(
        APP,
        consents.map((e) => e.id),
      )
    ).size,
  ).toBe(0);
  expect(await report(id, { status: "completed", tasks: 2 })).toMatchObject({
    status: "completed",
    openTasks: 0,
  });
  const all = await callAdmin<{ requests: PortalRequestView[] }>(`/requests?app=${APP}`);
  expect(all.body.requests.map((r) => [r.status, r.tasks])).toEqual([
    ["completed", { total: 2, open: 0 }],
  ]);
});

test("a completion the app reports before its tasks arrived waits for them", async () => {
  const { id } = await erasure();
  // The app says it made one task; core holds none yet.
  expect(await report(id, { status: "completed", tasks: 1 })).toMatchObject({
    status: "in_progress",
    openTasks: 0,
  });
  const one = task({ cause: "erasure", request: id });
  await send([one]);
  expect((await (await testStore()).getRequest(id))?.status).toBe("in_progress");
  // A task for another party's request is not taken for this one.
  const foreign = task({ cause: "erasure", request: id, subject: `person:${APP}/u2` });
  expect(
    v.parse(DeletionTasksResponseSchema, (await send([foreign])).body).results[0],
  ).toMatchObject({ status: "rejected", reason: "unknown_request" });
  await done(await deletionTaskId(one));
  expect((await (await testStore()).getRequest(id))?.status).toBe("completed");
});

test("tasks marked done before the app reports: the report completes the erasure", async () => {
  const { id } = await erasure();
  const one = task({ cause: "erasure", request: id });
  await send([one]);
  await done(await deletionTaskId(one));
  // Not complete yet: the app's automatic deletion has not run.
  expect((await (await testStore()).getRequest(id))?.status).toBe("in_progress");
  const completedAt = at(-10);
  expect(await report(id, { status: "completed", completedAt, tasks: 1 })).toMatchObject({
    status: "completed",
    completedAt,
    openTasks: 0,
  });
});

test("the scheduled poll learns of the app's completion once, then waits for the tasks only", async () => {
  const { id } = await erasure();
  const one = task({ cause: "erasure", request: id });
  await send([one]);
  // The app answers the poll as it would report: its part is done, and it made one task.
  await controlApp(APP, {
    statuses: {
      [`job-${id}`]: { id: `job-${id}`, kind: "erasure", status: "completed", tasks: 1 },
    },
  });
  const polls = async () =>
    (await received(APP)).filter((request) => request.path === `/requests/job-${id}`).length;
  await runScheduled(env, Date.now());
  expect(await polls()).toBe(1);
  expect(await (await testStore()).getRequest(id)).toMatchObject({
    status: "in_progress",
    reportedStatus: "completed",
    expectedTasks: 1,
  });
  // The app is not asked again: what is left is the privacy contact's.
  await runScheduled(env, Date.now());
  expect(await polls()).toBe(1);
  await done(await deletionTaskId(one));
  expect((await (await testStore()).getRequest(id))?.status).toBe("completed");
});

test("an erasure without manual steps completes with the app's report", async () => {
  const { id } = await erasure();
  expect(await report(id, { status: "completed" })).toMatchObject({
    status: "completed",
    openTasks: 0,
  });
});

test("the portal tells the user what is left for them to do after a withdrawal and an erasure", async () => {
  const version = (await (await testStore()).policyInForce(APP))?.version;
  if (!version) throw new Error("No policy in force");
  await consent(APP, version, { subject: PERSON, granted: ["analytics", "newsletter"] });
  const session = await userSession(U1);
  const guidance = {
    declaration: "analytics",
    kind: "host",
    pattern: "*.analytics.example",
    text: "Sign in at Example Analytics and delete your profile.",
    link: "https://privacy.analytics.example/delete",
  };

  const withdrawn = await callUser<WithdrawalView>("/withdrawals", session, {
    body: { declarations: ["analytics"] },
  });
  expect(withdrawn.status).toBe(201);
  expect(withdrawn.body.guidance).toEqual([guidance]);
  // A rule for the privacy contact is no guidance for the user.
  const other = await callUser<WithdrawalView>("/withdrawals", session, {
    body: { declarations: ["newsletter"] },
  });
  expect(other.body.guidance).toEqual([]);

  // An erasure of everything concerns every declaration.
  const filed = await callUser<{ request: PortalRequestView } & Refusal>("/requests", session, {
    body: { kind: "erasure" },
  });
  expect(filed.body.request.guidance).toEqual([guidance]);
  expect(filed.body.request.tasks).toEqual({ total: 0, open: 0 });
  const listed = await callUser<{ requests: PortalRequestView[] }>("/requests", session);
  expect(listed.body.requests.map((r) => r.guidance)).toEqual([[guidance]]);
  const read = await callUser<{ request: PortalRequestView }>(
    `/requests/${filed.body.request.id}`,
    session,
  );
  expect(read.body.request.guidance).toEqual([guidance]);
  // An erasure of one declaration shows the guidance of that declaration only; an export none.
  const partial = await callUser<{ request: PortalRequestView }>("/requests", session, {
    body: { kind: "erasure", declaration: "newsletter" },
  });
  expect(partial.body.request.guidance).toEqual([]);
  const exported = await callUser<{ request: PortalRequestView }>("/requests", session, {
    body: { kind: "export" },
  });
  expect(exported.body.request.guidance).toEqual([]);
});

test("new tasks are announced to the notifiers through the queue, without a party", async () => {
  await callAdmin("/plugins/core.notify-webhook/config", {
    method: "PUT",
    body: { url: `https://${APP}.test/notify` },
  });
  await send([task(), task({ ref: "contact-8842" })]);
  const notice = await waitForReceived(
    APP,
    (request) => request.path === "/notify" && request.body?.["type"] === "deletion_tasks.created",
  );
  expect(notice.body).toEqual({ type: "deletion_tasks.created", app: APP, tasks: 2 });
});
