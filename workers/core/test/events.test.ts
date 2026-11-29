import {
  computeSyncState,
  eventId,
  PROBLEM_CONTENT_TYPE,
  problemCode,
  verifyEventId,
} from "@consentedge/schema";
import type {
  EventInput,
  EventsBatchResponse,
  Hash,
  Problem,
  StoredEvent,
} from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { GENESIS_HASH } from "../src/log/chain.ts";
import type { Store } from "../src/store/index.ts";
import {
  at,
  granted,
  manifestOf,
  publish,
  publishDocument,
  withdrawn,
} from "./support/fixtures.ts";
import { callJson, clearRecords, registerApp, testStore, type TestApp } from "./support/harness.ts";

let store: Store;

beforeEach(async () => {
  await clearRecords();
  store = await testStore();
  for (const app of ["app-a", "app-b"]) {
    await registerApp(app);
    await publish(store, manifestOf(app));
    await publishDocument(store, app, "terms");
  }
});

async function submit(app: TestApp, events: EventInput[]): Promise<EventsBatchResponse["results"]> {
  const { status, body } = await callJson<EventsBatchResponse>("/v1/events", {
    as: app,
    body: { events },
  });
  expect(status).toBe(200);
  return body.results;
}

async function rows<T>(sql: string): Promise<T[]> {
  return (await env.DB.prepare(sql).all<T>()).results;
}

test("an event is stored under the hash of its content", async () => {
  const event = granted("app-a", "u1");
  const results = await submit("app-a", [event]);
  expect(results).toEqual([{ id: await eventId(event), status: "stored" }]);

  const stored = await store.subjectEvents("app-a", "person:app-a/u1");
  expect(stored).toEqual([{ ...event, id: await eventId(event) }]);
  expect(await verifyEventId(stored[0] as StoredEvent)).toBe(true);
});

test("submitting an event again changes nothing", async () => {
  const first = granted("app-a", "u1");
  const second = withdrawn("app-a", "u1", { occurredAt: at(-5000) });
  expect((await submit("app-a", [first])).map((r) => r.status)).toEqual(["stored"]);
  const before = await store.bucketDigests("app-a");
  const head = await store.logHead();

  expect((await submit("app-a", [first])).map((r) => r.status)).toEqual(["duplicate"]);
  expect(await store.bucketDigests("app-a")).toEqual(before);
  expect(await store.logHead()).toEqual(head);

  // A batch may mix old and new, and repeat itself.
  expect((await submit("app-a", [first, second, second])).map((r) => r.status)).toEqual([
    "duplicate",
    "stored",
    "duplicate",
  ]);
  expect(await rows("SELECT seq FROM events")).toHaveLength(2);
});

test("a malformed event refuses the whole batch and stores nothing", async () => {
  const good = granted("app-a", "u1");
  const cases: unknown[] = [
    { ...good, context: { locale: "de", ip: "203.0.113.9" } },
    { ...good, userAgent: "Mozilla/5.0" },
    { ...good, note: "free text" },
    { ...good, v: 1 },
    { ...good, type: "clicked" },
    { ...good, occurredAt: "2026-11-28T17:00:00Z" },
    { ...good, subject: "person:app-a/someone@example.org" },
    { ...good, authority: undefined },
    { ...good, id: "sha256:" + "0".repeat(64) },
  ];
  for (const bad of cases) {
    const { status, body, response } = await callJson("/v1/events", {
      as: "app-a",
      body: { events: [good, bad] },
    });
    expect(status).toBe(422);
    expect(response.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect(problemCode(body as Problem)).toBe("invalid_event");
    const issues = (body as { issues: { path: string }[] }).issues;
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.path.startsWith("events.1"))).toBe(true);
    // The problem document names where, never what was sent.
    const text = JSON.stringify(body);
    for (const sent of ["203.0.113.9", "Mozilla", "free text", "clicked", "someone@"]) {
      expect(text).not.toContain(sent);
    }
  }
  expect(await rows("SELECT seq FROM events")).toHaveLength(0);
});

test("a body that is not a batch is an invalid request", async () => {
  const bodies = [{ rawBody: "{not json" }, { body: {} }, { body: { events: [] } }, { body: [] }];
  for (const options of bodies) {
    const { status, body } = await callJson("/v1/events", { as: "app-a", ...options });
    expect(status).toBe(400);
    expect(problemCode(body as Problem)).toBe("invalid_request");
  }
  const tooMany = Array.from({ length: 501 }, (_, i) => granted("app-a", `u${i}`));
  const { status } = await callJson("/v1/events", { as: "app-a", body: { events: tooMany } });
  expect(status).toBe(400);

  const huge = await callJson("/v1/events", { as: "app-a", rawBody: `"${"x".repeat(2_000_001)}"` });
  expect(huge.status).toBe(413);
  expect(problemCode(huge.body as Problem)).toBe("invalid_request");
});

test("events an app may not record are rejected one by one, with the reason", async () => {
  const ok = granted("app-a", "u1");
  const batch: EventInput[] = [
    ok,
    granted("app-b", "u1", { purpose: "app-a/newsletter" }),
    granted("app-a", "u2", { actor: "person:app-b/admin" }),
    granted("app-a", "u3", { purpose: "app-b/newsletter" }),
    granted("app-a", "u4", { origin: "core" }),
    granted("app-a", "u5", { origin: "gate" }),
    granted("app-a", "u6", { authority: ["terms.accept"] }),
    granted("app-a", "u7", { occurredAt: at(10 * 60_000) }),
    granted("app-a", "u8", { purpose: "app-a/never-declared" }),
    {
      v: 0,
      type: "accepted",
      subject: "person:app-a/u9",
      actor: "person:app-a/u9",
      authority: ["terms.accept"],
      document: "undeclared_document",
      policy: "sha256:" + "e".repeat(64),
      revision: 1,
      occurredAt: at(-1000),
      origin: "app",
    },
  ];
  const results = await submit("app-a", batch);
  expect(results.map((r) => (r.status === "rejected" ? r.reason : r.status))).toEqual([
    "stored",
    "foreign_app",
    "foreign_app",
    "foreign_app",
    "origin_not_allowed",
    "origin_not_allowed",
    "missing_authority",
    "in_the_future",
    "unknown_purpose",
    "unknown_purpose",
  ]);
  expect(results.map((r) => r.id)).toEqual(await Promise.all(batch.map((e) => eventId(e))));
  expect(await rows("SELECT seq FROM events")).toHaveLength(1);
});

test("an event within the skew window ahead of now is accepted", async () => {
  const results = await submit("app-a", [granted("app-a", "u1", { occurredAt: at(60_000) })]);
  expect(results[0]?.status).toBe("stored");
});

test("every event type is stored with its own members", async () => {
  const person = "person:app-a/u1";
  const common = { v: 0, subject: person, occurredAt: at(-1000), origin: "app" } as const;
  const acting = { actor: person } as const;
  const policy = "sha256:" + "e".repeat(64);
  const batch: EventInput[] = [
    { ...common, type: "notice_shown", document: "terms", policy },
    {
      ...common,
      ...acting,
      authority: ["terms.accept"],
      type: "accepted",
      document: "terms",
      policy,
      revision: 1,
    },
    {
      ...common,
      ...acting,
      authority: ["privacy.manage"],
      type: "objected",
      purpose: "app-a/analytics",
      revision: 1,
    },
    {
      ...common,
      ...acting,
      authority: ["data.request"],
      type: "request_export",
      request: "req_1",
      deadline: at(30 * 86_400_000),
    },
    {
      ...common,
      ...acting,
      authority: ["data.request"],
      type: "request_erasure",
      request: "req_2",
      deadline: at(30 * 86_400_000),
      purpose: "app-a/newsletter",
    },
    { ...common, type: "request_completed", request: "req_1" },
    {
      v: 0,
      type: "notice_shown",
      subject: "device:sub_3kTm",
      document: "terms",
      policy,
      occurredAt: at(-1000),
      origin: "app",
      context: { locale: "de", region: "DE" },
    },
  ];
  expect((await submit("app-a", batch)).map((r) => r.status)).toEqual(batch.map(() => "stored"));
  expect(await rows("SELECT type, purpose, document, request FROM events ORDER BY seq")).toEqual([
    { type: "notice_shown", purpose: null, document: "terms", request: null },
    { type: "accepted", purpose: null, document: "terms", request: null },
    { type: "objected", purpose: "app-a/analytics", document: null, request: null },
    { type: "request_export", purpose: null, document: null, request: "req_1" },
    { type: "request_erasure", purpose: "app-a/newsletter", document: null, request: "req_2" },
    { type: "request_completed", purpose: null, document: null, request: "req_1" },
    { type: "notice_shown", purpose: null, document: "terms", request: null },
  ]);
  expect(await store.subjectDocumentEvents("app-a", person)).toHaveLength(2);
  // Only `objected` decides a grant; requests and document events do not.
  expect((await store.getGrants("app-a", person)).map((g) => [g.purpose, g.state])).toEqual([
    ["app-a/analytics", "objected"],
  ]);
});

test("grants follow the events, in whatever order they arrive", async () => {
  const subject = "person:app-a/u1";
  const grant1 = granted("app-a", "u1", { occurredAt: at(-3_600_000) });
  const withdrawal = withdrawn("app-a", "u1", { occurredAt: at(-1_800_000) });
  // Two minutes after the withdrawal: inside the skew window, so the withdrawal still wins.
  const hasty = granted("app-a", "u1", { occurredAt: at(-1_800_000 + 120_000) });
  const grant2 = granted("app-a", "u1", { occurredAt: at(-600_000), revision: 2 });

  await submit("app-a", [grant1]);
  expect(await store.getGrants("app-a", subject)).toMatchObject([
    { purpose: "app-a/newsletter", state: "granted", revision: 1, event: await eventId(grant1) },
  ]);

  // The later grant arrives before the withdrawal that precedes it.
  await submit("app-a", [grant2]);
  expect(await store.getGrants("app-a", subject)).toMatchObject([
    { state: "granted", revision: 2, event: await eventId(grant2) },
  ]);
  await submit("app-a", [withdrawal, hasty]);
  expect(await store.getGrants("app-a", subject)).toMatchObject([
    { state: "granted", revision: 2, event: await eventId(grant2) },
  ]);

  // Another subject, same events without the late grant: withdrawn, despite the hasty re-grant.
  const other = (event: EventInput): EventInput =>
    ({ ...event, subject: "person:app-a/u2", actor: "person:app-a/u2" }) as EventInput;
  await submit("app-a", [other(hasty), other(grant1), other(withdrawal)]);
  expect(await store.getGrants("app-a", "person:app-a/u2")).toMatchObject([
    { state: "withdrawn", event: await eventId(other(withdrawal)) },
  ]);
});

test("digests match what the protocol's functions compute from the events", async () => {
  const batch: EventInput[] = [];
  for (let i = 0; i < 40; i++) {
    batch.push(granted("app-a", `u${i}`));
    if (i % 3 === 0) batch.push(withdrawn("app-a", `u${i}`, { occurredAt: at(-1000) }));
  }
  await submit("app-a", batch.slice(0, 25));
  await submit("app-a", batch.slice(20));

  const bySubject = new Map<string, Hash[]>();
  for (const event of batch) {
    bySubject.set(event.subject, [...(bySubject.get(event.subject) ?? []), await eventId(event)]);
  }
  const expected = await computeSyncState(bySubject);
  expect(await store.bucketDigests("app-a")).toEqual(expected.buckets);
  for (const [n, subjects] of expected.subjects.entries()) {
    if (subjects.length === 0) continue;
    expect(await store.bucket("app-a", n)).toEqual({ digest: expected.buckets[n], subjects });
  }
  expect(
    await rows("SELECT app, sum(subjects) AS subjects FROM digest_buckets GROUP BY app"),
  ).toEqual([{ app: "app-a", subjects: 40 }]);
});

test("the log is one hash chain across apps, and verifies", async () => {
  await submit("app-a", [granted("app-a", "u1"), granted("app-a", "u2")]);
  await submit("app-b", [granted("app-b", "u1")]);
  await submit("app-a", [withdrawn("app-a", "u1", { occurredAt: at(-1000) })]);

  const entries = await rows<{ seq: number; app: string; prev_hash: string; entry_hash: string }>(
    "SELECT seq, app, prev_hash, entry_hash FROM events ORDER BY seq",
  );
  expect(entries.map((entry) => [entry.seq, entry.app])).toEqual([
    [1, "app-a"],
    [2, "app-a"],
    [3, "app-b"],
    [4, "app-a"],
  ]);
  expect(entries[0]?.prev_hash).toBe(GENESIS_HASH);
  for (let i = 1; i < entries.length; i++) {
    expect(entries[i]?.prev_hash).toBe(entries[i - 1]?.entry_hash);
  }
  expect(await store.verifyLog()).toEqual({
    ok: true,
    checked: 4,
    head: { seq: 4, hash: entries[3]?.entry_hash },
    complete: true,
  });
  expect(await store.logHead()).toEqual({ seq: 4, hash: entries[3]?.entry_hash });

  // In stretches, as a scheduled job would.
  const firstHalf = await store.verifyLog({ limit: 2 });
  expect(firstHalf).toMatchObject({ ok: true, checked: 2, complete: false });
  expect(await store.verifyLog({ after: 2, limit: 2 })).toMatchObject({ ok: true, checked: 2 });
  expect(await store.verifyLog({ after: 4 })).toMatchObject({
    ok: true,
    checked: 0,
    complete: true,
  });
  expect(await store.verifyLog({ after: 9 })).toMatchObject({ ok: false, fault: "gap" });
});

test("tampering with the log is detected", async () => {
  await submit("app-a", [granted("app-a", "u1"), granted("app-a", "u2"), granted("app-a", "u3")]);
  const pristine = await rows<Record<string, string | number>>("SELECT * FROM events ORDER BY seq");
  const restore = async () => {
    await env.DB.exec("DELETE FROM events");
    for (const row of pristine) {
      const columns = Object.keys(row);
      await env.DB.prepare(
        `INSERT INTO events (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      )
        .bind(...Object.values(row))
        .run();
    }
    expect(await store.verifyLog()).toMatchObject({ ok: true, checked: 3 });
  };

  // An event's content is changed.
  await env.DB.exec(
    `UPDATE events SET body = replace(body, '"granted"', '"withdrawn"') WHERE seq = 2`,
  );
  expect(await store.verifyLog()).toEqual({
    ok: false,
    checked: 1,
    seq: 2,
    fault: "event_id_mismatch",
  });
  await restore();

  // An entry is replaced by another event, with its own correct ID.
  const other = await eventId(granted("app-a", "intruder"));
  await env.DB.prepare("UPDATE events SET id = ?, body = ? WHERE seq = 2")
    .bind(other, JSON.stringify(granted("app-a", "intruder")))
    .run();
  expect((await store.verifyLog()).ok).toBe(false);
  await restore();

  // The time of receipt is changed.
  await env.DB.exec("UPDATE events SET received_at = '2020-01-01T00:00:00.000Z' WHERE seq = 1");
  expect(await store.verifyLog()).toMatchObject({
    ok: false,
    seq: 1,
    fault: "entry_hash_mismatch",
  });
  await restore();

  // An entry is removed from the middle.
  await env.DB.exec("DELETE FROM events WHERE seq = 2");
  expect(await store.verifyLog()).toMatchObject({ ok: false, seq: 3, fault: "gap" });
  await restore();

  // An entry is removed and the later ones renumbered.
  await env.DB.exec("DELETE FROM events WHERE seq = 2");
  await env.DB.exec("UPDATE events SET seq = 2 WHERE seq = 3");
  expect(await store.verifyLog()).toMatchObject({ ok: false, seq: 2, fault: "broken_link" });
  await restore();

  // The chain is recomputed from a changed entry on, but only up to there: the next link breaks.
  await env.DB.exec(`UPDATE events SET entry_hash = '${GENESIS_HASH}' WHERE seq = 1`);
  expect(await store.verifyLog()).toMatchObject({
    ok: false,
    seq: 1,
    fault: "entry_hash_mismatch",
  });
});

test("concurrent batches from several apps all land, in one unbroken chain", async () => {
  const batches = Array.from({ length: 16 }, (_, i) => {
    const app: TestApp = i % 2 === 0 ? "app-a" : "app-b";
    return { app, events: [granted(app, `c${i}`), granted(app, `d${i}`)] };
  });
  const results = await Promise.all(batches.map(({ app, events }) => submit(app, events)));
  expect(results.flat().every((result) => result.status === "stored")).toBe(true);

  const seqs = await rows<{ seq: number }>("SELECT seq FROM events ORDER BY seq");
  expect(seqs.map((row) => row.seq)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
  expect(await store.verifyLog()).toMatchObject({ ok: true, checked: 32, complete: true });

  for (const app of ["app-a", "app-b"] as const) {
    const bySubject = new Map<string, Hash[]>();
    for (const batch of batches.filter((b) => b.app === app)) {
      for (const event of batch.events) bySubject.set(event.subject, [await eventId(event)]);
    }
    expect(await store.bucketDigests(app)).toEqual((await computeSyncState(bySubject)).buckets);
  }
});

test("the same event sent twice at once is stored once", async () => {
  const event = granted("app-a", "u1");
  const results = await Promise.all(Array.from({ length: 6 }, () => submit("app-a", [event])));
  expect(results.flat().filter((r) => r.status === "stored")).toHaveLength(1);
  expect(results.flat().filter((r) => r.status === "duplicate")).toHaveLength(5);
  expect(await rows("SELECT seq FROM events")).toHaveLength(1);
});

test("a full batch of 500 events is one append", async () => {
  const batch = Array.from({ length: 500 }, (_, i) => granted("app-a", `bulk${i}`));
  const results = await submit("app-a", batch);
  expect(results.filter((r) => r.status === "stored")).toHaveLength(500);
  expect(await store.verifyLog()).toMatchObject({ ok: true, checked: 500, complete: true });
  expect(await rows("SELECT subject FROM grants")).toHaveLength(500);
});

test("nothing about the client is stored", async () => {
  const { status } = await callJson("/v1/events", {
    as: "app-a",
    body: { events: [granted("app-a", "u1")] },
    headers: {
      "cf-connecting-ip": "203.0.113.77",
      "x-forwarded-for": "203.0.113.77",
      "x-real-ip": "203.0.113.77",
      "user-agent": "TellTaleAgent/9.9",
      referer: "https://referrer.example/page",
    },
  });
  expect(status).toBe(200);
  const tables = await rows<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  );
  let dump = "";
  for (const { name } of tables) dump += JSON.stringify(await rows(`SELECT * FROM "${name}"`));
  for (const key of (await env.CACHE.list()).keys) dump += await env.CACHE.get(key.name);
  expect(dump).toContain("person:app-a/u1");
  for (const trace of ["203.0.113.77", "TellTaleAgent", "referrer.example"]) {
    expect(dump).not.toContain(trace);
  }
});
