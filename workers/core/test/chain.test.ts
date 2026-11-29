import { hashString } from "@consentedge/schema";
import type { Hash, StoredEvent } from "@consentedge/schema";
import { expect, test } from "vitest";
import { planAppend } from "../src/events/plan.ts";
import {
  entryHash,
  eventBody,
  GENESIS,
  GENESIS_HASH,
  verifyEntries,
  type LogEntry,
} from "../src/log/chain.ts";

async function chain(length: number): Promise<LogEntry[]> {
  const entries: LogEntry[] = [];
  let prev = GENESIS_HASH;
  for (let seq = 1; seq <= length; seq++) {
    const body = eventBody({ v: 0, n: seq });
    const content = {
      seq,
      event: await hashString(body),
      app: "example",
      receivedAt: "2026-11-28T17:00:00.000Z",
    };
    const hash = await entryHash(content, prev);
    entries.push({ ...content, body, prev, hash });
    prev = hash;
  }
  return entries;
}

test("the stored body is the canonical form without the ID", () => {
  expect(eventBody({ id: "sha256:x", b: 1, a: "é" })).toBe('{"a":"é","b":1}');
});

test("an entry hash covers position, event, app, time of receipt and the previous hash", async () => {
  const content = {
    seq: 1,
    event: `sha256:${"a".repeat(64)}` as Hash,
    app: "example",
    receivedAt: "2026-11-28T17:00:00.000Z",
  };
  const base = await entryHash(content, GENESIS_HASH);
  expect(base).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(await entryHash(content, GENESIS_HASH)).toBe(base);
  const variants = [
    entryHash({ ...content, seq: 2 }, GENESIS_HASH),
    entryHash({ ...content, event: `sha256:${"b".repeat(64)}` as Hash }, GENESIS_HASH),
    entryHash({ ...content, app: "other" }, GENESIS_HASH),
    entryHash({ ...content, receivedAt: "2026-11-28T17:00:00.001Z" }, GENESIS_HASH),
    entryHash(content, base),
  ];
  for (const variant of await Promise.all(variants)) expect(variant).not.toBe(base);
});

test("a sound chain verifies, from the start or from any entry", async () => {
  const entries = await chain(5);
  expect(await verifyEntries(entries)).toEqual({
    ok: true,
    checked: 5,
    head: { seq: 5, hash: entries[4]?.hash },
  });
  expect(await verifyEntries([])).toEqual({ ok: true, checked: 0, head: GENESIS });
  const anchor = { seq: 2, hash: entries[1]?.hash as Hash };
  expect(await verifyEntries(entries.slice(2), anchor)).toMatchObject({ ok: true, checked: 3 });
  expect(await verifyEntries(entries.slice(2))).toMatchObject({ ok: false, seq: 3, fault: "gap" });
});

test("each kind of damage is named", async () => {
  const entries = await chain(4);
  const damaged = (index: number, change: Partial<LogEntry>): LogEntry[] =>
    entries.map((entry, i) => (i === index ? { ...entry, ...change } : entry));

  expect(await verifyEntries(damaged(1, { body: '{"n":99,"v":0}' }))).toEqual({
    ok: false,
    checked: 1,
    seq: 2,
    fault: "event_id_mismatch",
  });
  expect(await verifyEntries(damaged(2, { app: "other" }))).toMatchObject({
    seq: 3,
    fault: "entry_hash_mismatch",
  });
  expect(await verifyEntries(damaged(2, { prev: GENESIS_HASH }))).toMatchObject({
    seq: 3,
    fault: "broken_link",
  });
  expect(await verifyEntries([entries[0], entries[2]] as LogEntry[])).toMatchObject({
    seq: 3,
    fault: "gap",
  });
});

test("a plan is the same whatever the order of the snapshot, and chains on the head", async () => {
  const event = (
    person: string,
    type: "granted" | "withdrawn",
    occurredAt: string,
    digit: string,
  ) =>
    ({
      v: 0,
      id: `sha256:${digit.repeat(64)}`,
      type,
      subject: `person:example/${person}`,
      actor: `person:example/${person}`,
      authority: ["consent.manage"],
      purpose: "example/newsletter",
      revision: 1,
      occurredAt,
      origin: "app",
    }) as StoredEvent;
  const submitted = [
    event("u1", "granted", "2026-11-28T10:00:00.000Z", "a"),
    event("u1", "withdrawn", "2026-11-28T11:00:00.000Z", "b"),
    event("u2", "granted", "2026-11-28T10:00:00.000Z", "c"),
    event("u1", "granted", "2026-11-28T10:00:00.000Z", "a"),
  ];
  const head = { seq: 41, hash: `sha256:${"9".repeat(64)}` as Hash };
  const options = { receivedAt: "2026-11-28T12:00:00.000Z", skewWindowMs: 300_000 };
  const plan = await planAppend(
    "example",
    submitted,
    { head, events: [], buckets: new Map() },
    options,
  );

  expect(plan.outcomes).toEqual(["stored", "stored", "stored", "duplicate"]);
  expect(plan.events.map((row) => row.seq)).toEqual([42, 43, 44]);
  expect(plan.events[0]?.prevHash).toBe(head.hash);
  expect(plan.events[1]?.prevHash).toBe(plan.events[0]?.entryHash);
  expect(plan.head).toEqual({ seq: 44, hash: plan.events[2]?.entryHash });
  expect(plan.grants.map((grant) => [grant.subject, grant.state])).toEqual([
    ["person:example/u1", "withdrawn"],
    ["person:example/u2", "granted"],
  ]);
  expect(plan.digests.map((row) => [row.subject, row.events])).toEqual([
    ["person:example/u1", 2],
    ["person:example/u2", 1],
  ]);
  expect(plan.buckets.reduce((sum, bucket) => sum + bucket.subjects, 0)).toBe(2);

  // Planning the last two on top of a snapshot that already holds the first gives the same state.
  const known = [
    {
      id: submitted[0]?.id as Hash,
      subject: "person:example/u1",
      type: "granted" as const,
      purpose: "example/newsletter",
      occurredAt: "2026-11-28T10:00:00.000Z",
      revision: 1,
    },
  ];
  const first = plan.digests.find((row) => row.subject === "person:example/u1");
  const later = await planAppend(
    "example",
    submitted.slice(1, 3),
    { head, events: known, buckets: new Map() },
    options,
  );
  expect(later.grants).toEqual(plan.grants);
  expect(later.digests.find((row) => row.subject === "person:example/u1")).toEqual(first);
});
