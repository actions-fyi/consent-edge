import {
  bucketOf,
  buildPath,
  computeSyncState,
  diffBuckets,
  diffEvents,
  diffSubjects,
  eventId,
  hashString,
  problemCode,
  ROUTES,
  rootDigest,
  SubjectEventsResponseSchema,
  SyncBucketResponseSchema,
  SyncRootResponseSchema,
} from "@consentedge/schema";
import type {
  EventInput,
  Hash,
  Problem,
  SubjectEventsResponse,
  SyncBucketResponse,
  SyncRootResponse,
} from "@consentedge/schema";
import { beforeAll, expect, test } from "vitest";
import * as v from "valibot";
import { at, inForce, setUp, withdrawal } from "./support/fixtures.ts";
import { callJson, clearRecords, registerApp, type TestApp } from "./support/harness.ts";

const DEVICE = "device:sub_3kTm";

/** A record of an anonymous visitor: device subjects name no app, core keeps them per app. */
function deviceRecord(app: string, offsetMs: number): EventInput {
  return withdrawal(app, DEVICE, ["newsletter"], "app", at(offsetMs));
}

const person = (app: string, id: string) => `person:${app}/${id}`;

type SyncApp = Extract<TestApp, "app-a" | "app-b">;

const sent: Record<SyncApp, EventInput[]> = { "app-a": [], "app-b": [] };

async function expected(app: SyncApp) {
  const bySubject = new Map<string, Hash[]>();
  for (const event of sent[app]) {
    bySubject.set(event.subject, [...(bySubject.get(event.subject) ?? []), await eventId(event)]);
  }
  return computeSyncState(bySubject);
}

beforeAll(async () => {
  await clearRecords();
  await setUp();
  for (const app of ["app-a", "app-b"] as const) {
    await registerApp(app);
    await inForce(app);
  }
  for (let i = 0; i < 30; i++) {
    sent["app-a"].push(withdrawal("app-a", person("app-a", `u${i}`), ["newsletter"], "app"));
    if (i % 4 === 0) {
      sent["app-a"].push(
        withdrawal("app-a", person("app-a", `u${i}`), ["analytics"], "app", at(-2000)),
      );
    }
  }
  sent["app-a"].push(deviceRecord("app-a", -3000));
  sent["app-b"].push(
    withdrawal("app-b", person("app-b", "u0"), ["newsletter"], "app"),
    deviceRecord("app-b", -4000),
  );
  for (const app of ["app-a", "app-b"] as const) {
    const { status, body } = await callJson<{ results: { status: string }[] }>("/v1/events", {
      as: app,
      body: { events: sent[app] },
    });
    if (status !== 200 || body.results.some((result) => result.status !== "stored")) {
      throw new Error(`Seeding ${app} failed with status ${status}`);
    }
  }
});

test("the root is the hash over the app's 256 bucket digests", async () => {
  const { status, body } = await callJson<SyncRootResponse>(ROUTES.syncRoot.path, { as: "app-a" });
  expect(status).toBe(200);
  expect(v.is(SyncRootResponseSchema, body)).toBe(true);
  const state = await expected("app-a");
  expect(body).toEqual({ root: state.root, buckets: state.buckets });
  expect(body.root).toBe(await rootDigest(body.buckets));
});

test("a bucket lists its subjects with their digests, sorted", async () => {
  const state = await expected("app-a");
  for (const n of [await bucketOf("person:app-a/u0"), await bucketOf(DEVICE)]) {
    const { status, body } = await callJson<SyncBucketResponse>(
      buildPath(ROUTES.syncBucket, { n }),
      { as: "app-a" },
    );
    expect(status).toBe(200);
    expect(v.is(SyncBucketResponseSchema, body)).toBe(true);
    expect(body).toEqual({ bucket: n, digest: state.buckets[n], subjects: state.subjects[n] });
    expect(body.subjects.length).toBeGreaterThan(0);
  }
});

test("an empty bucket has the digest of nothing", async () => {
  const state = await expected("app-b");
  const empty = state.subjects.findIndex((subjects) => subjects.length === 0);
  const { body } = await callJson<SyncBucketResponse>(buildPath(ROUTES.syncBucket, { n: empty }), {
    as: "app-b",
  });
  expect(body).toEqual({ bucket: empty, digest: await hashString(""), subjects: [] });
});

test("bucket numbers outside 0 to 255 are refused", async () => {
  for (const n of ["256", "-1", "1.5", "abc", "007"]) {
    const { status, body } = await callJson<Problem>(`/v1/sync/buckets/${n}`, { as: "app-a" });
    expect(status).toBe(400);
    expect(problemCode(body)).toBe("invalid_request");
  }
});

test("a subject's events come back complete, ordered, with its digest", async () => {
  const subject = "person:app-a/u0";
  const { status, body } = await callJson<SubjectEventsResponse>(
    buildPath(ROUTES.subjectEvents, { subject }),
    { as: "app-a" },
  );
  expect(status).toBe(200);
  expect(v.is(SubjectEventsResponseSchema, body)).toBe(true);
  const mine = sent["app-a"].filter((event) => event.subject === subject);
  expect(
    body.events.map((event) => (event.type === "withdrawn" ? event.declarations : null)),
  ).toEqual([["analytics"], ["newsletter"]]);
  expect(body.events.map((event) => event.id).toSorted()).toEqual(
    (await Promise.all(mine.map((event) => eventId(event)))).toSorted(),
  );
  const state = await expected("app-a");
  const bucket = state.subjects[await bucketOf(subject)] ?? [];
  expect(body.digest).toBe(bucket.find((pair) => pair.subject === subject)?.digest);
});

test("a subject core has no events for answers empty, not with an error", async () => {
  const { status, body } = await callJson<SubjectEventsResponse>(
    buildPath(ROUTES.subjectEvents, { subject: "person:app-a/nobody" }),
    { as: "app-a" },
  );
  expect(status).toBe(200);
  expect(body).toEqual({
    subject: "person:app-a/nobody",
    digest: await hashString(""),
    events: [],
  });
});

test("a malformed subject is an invalid request", async () => {
  for (const subject of ["someone@example.org", "person:app-a", "user:app-a/1"]) {
    const { status, body } = await callJson<Problem>(buildPath(ROUTES.subjectEvents, { subject }), {
      as: "app-a",
    });
    expect(status).toBe(400);
    expect(problemCode(body)).toBe("invalid_request");
    expect(JSON.stringify(body)).not.toContain("example.org");
  }
});

test("each app sees only its own digests", async () => {
  const a = await callJson<SyncRootResponse>(ROUTES.syncRoot.path, { as: "app-a" });
  const b = await callJson<SyncRootResponse>(ROUTES.syncRoot.path, { as: "app-b" });
  const stateB = await expected("app-b");
  expect(b.body).toEqual({ root: stateB.root, buckets: stateB.buckets });
  expect(b.body.root).not.toBe(a.body.root);

  // A bucket that holds app-a's subjects holds none of them for app-b.
  const n = await bucketOf("person:app-a/u1");
  const bucket = await callJson<SyncBucketResponse>(buildPath(ROUTES.syncBucket, { n }), {
    as: "app-b",
  });
  expect(bucket.body.subjects.filter((pair) => pair.subject.includes("app-a"))).toEqual([]);
});

test("an app cannot read another app's subject", async () => {
  for (const subject of ["person:app-a/u0", "org:app-a/acme"]) {
    const { status, body } = await callJson<Problem>(buildPath(ROUTES.subjectEvents, { subject }), {
      as: "app-b",
    });
    expect(status).toBe(403);
    expect(problemCode(body)).toBe("forbidden");
    expect(JSON.stringify(body)).not.toContain("sha256:");
  }
});

test("a device is kept per app: the same device ID in two apps shares nothing", async () => {
  const path = buildPath(ROUTES.subjectEvents, { subject: DEVICE });
  const a = await callJson<SubjectEventsResponse>(path, { as: "app-a" });
  const b = await callJson<SubjectEventsResponse>(path, { as: "app-b" });
  expect(a.body.events).toHaveLength(1);
  expect(b.body.events).toHaveLength(1);
  expect(a.body.events[0]?.id).not.toBe(b.body.events[0]?.id);
  expect(a.body.digest).not.toBe(b.body.digest);
});

test("the same visitor ID may have records at two apps", async () => {
  for (const app of ["app-a", "app-b"] as const) {
    // Every event names its app, so the two records differ although the visitor ID is the same.
    const shared = withdrawal(app, "device:shared", ["newsletter"], "app", at(-9000));
    const { body } = await callJson<{ results: { status: string }[] }>("/v1/events", {
      as: app,
      body: { events: [shared] },
    });
    expect(body.results[0]?.status).toBe("stored");
    sent[app].push(shared);
  }
  const path = buildPath(ROUTES.subjectEvents, { subject: "device:shared" });
  const a = await callJson<SubjectEventsResponse>(path, { as: "app-a" });
  const b = await callJson<SubjectEventsResponse>(path, { as: "app-b" });
  expect(a.body.events.map((event) => event.app)).toEqual(["app-a"]);
  expect(b.body.events.map((event) => event.app)).toEqual(["app-b"]);
  expect(a.body.digest).not.toBe(b.body.digest);
});

test("the sync procedure finds exactly what one side is missing", async () => {
  // The app holds everything it sent, plus two events core never received.
  const unsent = [
    withdrawal("app-a", person("app-a", "u1"), ["analytics"], "app", at(-400)),
    withdrawal("app-a", person("app-a", "late"), ["newsletter"], "app"),
  ];
  const local = new Map<string, Hash[]>();
  for (const event of [...sent["app-a"], ...unsent]) {
    local.set(event.subject, [...(local.get(event.subject) ?? []), await eventId(event)]);
  }
  const localState = await computeSyncState(local);
  const remote = (await callJson<SyncRootResponse>(ROUTES.syncRoot.path, { as: "app-a" })).body;

  const buckets = diffBuckets(localState, remote);
  expect(buckets.toSorted()).toEqual(
    [
      ...new Set([await bucketOf("person:app-a/u1"), await bucketOf("person:app-a/late")]),
    ].toSorted(),
  );

  const missing: Hash[] = [];
  for (const n of buckets) {
    const bucket = (
      await callJson<SyncBucketResponse>(buildPath(ROUTES.syncBucket, { n }), { as: "app-a" })
    ).body;
    for (const difference of diffSubjects(localState.subjects[n] ?? [], bucket.subjects)) {
      const theirs = (
        await callJson<SubjectEventsResponse>(
          buildPath(ROUTES.subjectEvents, { subject: difference.subject }),
          { as: "app-a" },
        )
      ).body;
      const diff = diffEvents(
        local.get(difference.subject) ?? [],
        theirs.events.map((event) => event.id),
      );
      expect(diff.missingLocally).toEqual([]);
      missing.push(...diff.missingRemotely);
    }
  }
  expect(missing.toSorted()).toEqual(
    (await Promise.all(unsent.map((event) => eventId(event)))).toSorted(),
  );

  // After sending them, the roots agree.
  await callJson("/v1/events", { as: "app-a", body: { events: unsent } });
  sent["app-a"].push(...unsent);
  const after = (await callJson<SyncRootResponse>(ROUTES.syncRoot.path, { as: "app-a" })).body;
  expect(after.root).toBe(localState.root);
  expect(diffBuckets(localState, after)).toEqual([]);
});
