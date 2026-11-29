import {
  asHash,
  hashManifest,
  toTimestamp,
  type EventInput,
  type StoredEvent,
} from "@consentedge/schema";
import { expect, test } from "vitest";
import { CoreResponseError, EventRefusedError } from "../src/index.ts";
import {
  ACME,
  ALICE,
  APP,
  BOB,
  generate,
  harness,
  NEWSLETTER,
  SUMMARIES,
  type Harness,
} from "./support/fixtures.ts";

function coreEvent(
  h: Harness,
  type: "granted" | "withdrawn",
  subject: string,
  purpose: string,
  offsetMs = 0,
): EventInput {
  return {
    v: 0,
    type,
    subject,
    actor: subject.startsWith("person:") ? subject : ALICE,
    authority: ["consent.manage"],
    purpose,
    revision: 1,
    occurredAt: toTimestamp(h.clock.now() + offsetMs),
    origin: "core",
  };
}

async function localRoot(h: Harness): Promise<string> {
  // The app's root is not part of the public API; recompute it from what the app holds.
  const { computeSyncState } = await import("@consentedge/schema");
  const bySubject = new Map<string, ReturnType<typeof asHash>[]>();
  for (const subject of [ALICE, BOB, ACME, "person:example/carol"]) {
    const events = await h.ce.events(subject);
    if (events.length > 0) {
      bySubject.set(
        subject,
        events.map((event) => event.id),
      );
    }
  }
  return (await computeSyncState(bySubject)).root;
}

test("the first sync fetches the published manifest and counts as reconciliation", async () => {
  const h = await harness();
  expect(await h.ce.status()).toMatchObject({ manifest: null, reconciledAt: null });
  const result = await h.ce.sync();
  expect(result).toMatchObject({ ok: true, complete: true, manifestChanged: true, subjects: 0 });
  expect(await h.ce.status()).toMatchObject({
    manifest: await hashManifest(h.generated.manifest),
    manifestIsCompiled: true,
    reconciledAt: toTimestamp(h.clock.now()),
    reconciliationOverdue: false,
  });
  // An unchanged manifest is not stored again.
  expect((await h.ce.sync()).manifestChanged).toBe(false);
});

test("sync converges in both directions", async () => {
  const h = await harness();
  await h.ce.sync();

  // The app holds events core lacks …
  const aliceGrant = await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  const acmeGrant = await h.ce.grant({
    subject: ACME,
    purpose: SUMMARIES,
    actor: ALICE,
    authority: ["consent.manage", "privacy.manage"],
  });
  // … which do not reach core through the outbox in this test: simulate a lost outbox.
  await h.db.prepare(`DELETE FROM ${h.prefix}outbox`).run();

  // … and core holds events the app lacks: for a subject the app knows, and for new ones.
  const aliceAtCore = await h.core.record(coreEvent(h, "granted", ALICE, SUMMARIES, 1000));
  const bobAtCore = await h.core.record(coreEvent(h, "granted", BOB, NEWSLETTER, 2000));
  const carolAtCore = await h.core.record(
    coreEvent(h, "granted", "person:example/carol", NEWSLETTER),
  );

  expect(await h.ce.entitled(BOB, NEWSLETTER)).toBe(false);
  const result = await h.ce.sync();
  expect(result).toMatchObject({
    ok: true,
    complete: true,
    sent: 2,
    received: 3,
    subjects: 4,
    rejected: 0,
  });

  // Both sides now hold the same events …
  const ids = (events: StoredEvent[]): string[] => events.map((event) => event.id).toSorted();
  expect(ids(await h.ce.events(ALICE))).toEqual([aliceGrant.id, aliceAtCore.id].toSorted());
  expect(h.core.eventIds(ALICE).toSorted()).toEqual([aliceGrant.id, aliceAtCore.id].toSorted());
  expect(h.core.eventIds(ACME)).toEqual([acmeGrant.id]);
  expect(ids(await h.ce.events(BOB))).toEqual([bobAtCore.id]);
  expect(ids(await h.ce.events("person:example/carol"))).toEqual([carolAtCore.id]);
  // … and the same root.
  expect(await localRoot(h)).toBe((await h.core.syncState()).root);

  // What arrived from core is effective.
  expect(await h.ce.entitled(BOB, NEWSLETTER)).toBe(true);
  expect(await h.ce.entitled(ALICE, SUMMARIES)).toBe(true);

  // A second run finds equal roots and exchanges nothing.
  const calls = h.core.callCount;
  const again = await h.ce.sync();
  expect(again).toMatchObject({ ok: true, complete: true, sent: 0, received: 0, subjects: 0 });
  expect(h.core.calls.slice(calls)).toEqual([
    `GET /v1/apps/${APP}/manifests/current`,
    `GET /v1/apps/${APP}/policy-versions`,
    "GET /.well-known/jwks.json",
    "GET /v1/sync/root",
  ]);
});

test("the same events in another arrival order give the same state", async () => {
  const h = await harness();
  await h.ce.sync();
  // Core holds a withdrawal that is older than the grant the app records afterwards, but within
  // the skew window: the withdrawal wins on both sides (protocol §6).
  await h.core.record(coreEvent(h, "withdrawn", ALICE, NEWSLETTER, -60_000));
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  await h.ce.sync();
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({
    entitled: false,
    reason: "consent_withdrawn",
  });
});

test("events core refuses for good are kept as rejected and not offered again", async () => {
  const deleted: string[] = [];
  const h = await harness({
    deletion: { [SUMMARIES]: ({ subject, reason }) => void deleted.push(`${subject} ${reason}`) },
  });
  await h.ce.sync();
  h.core.forbiddenPurposes.add(SUMMARIES);
  const refused = await h.ce.grant({ subject: ACME, actor: ALICE, purpose: SUMMARIES });
  const kept = await h.ce.grant({ subject: ACME, actor: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ACME, SUMMARIES)).toBe(true);

  const first = await h.ce.sync();
  expect(first).toMatchObject({ ok: true, sent: 1, rejected: 1 });
  expect((await h.ce.status()).outbox).toEqual({ pending: 0, retrying: 0, rejected: 1 });
  expect(h.core.eventIds(ACME)).toEqual([kept.id]);
  // The app is told, with the event's ID and core's reason and nothing about the subject.
  expect(h.errors).toHaveLength(1);
  expect(h.errors[0]?.error).toBeInstanceOf(EventRefusedError);
  expect(h.errors[0]?.error).toMatchObject({
    event: refused.id,
    type: "granted",
    reason: "wrong_instrument",
    retried: false,
  });

  // A consent the system of record does not hold does not count in the app either, and the
  // event stays in the app's records.
  expect(await h.ce.decide(ACME, SUMMARIES)).toMatchObject({
    entitled: false,
    reason: "consent_missing",
  });
  expect((await h.ce.events(ACME)).map((event) => event.id)).toContain(refused.id);
  // What was stored on the strength of it is deleted like after a withdrawal.
  expect(deleted).toEqual([`${ACME} rejected`]);

  // The refused event has left the synced set: both sides agree, and nothing is sent again.
  const calls = h.core.callCount;
  const second = await h.ce.sync();
  expect(second).toMatchObject({ ok: true, complete: true, sent: 0, rejected: 0, subjects: 0 });
  expect(h.core.calls.slice(calls)).not.toContain("POST /v1/events");
  expect(h.core.calls.slice(calls).filter((call) => call.includes("/sync/buckets/"))).toEqual([]);
});

test("an event core refuses for a reason that may pass is offered again, with a growing delay", async () => {
  const h = await harness();
  await h.ce.sync();
  // Core has not seen the manifest that declares the purpose yet.
  h.core.refusedPurposes.add(NEWSLETTER);
  const event = await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.sync()).toMatchObject({ ok: true, sent: 0, rejected: 1 });
  expect((await h.ce.status()).outbox).toEqual({ pending: 1, retrying: 1, rejected: 0 });
  expect(h.errors.map((failure) => failure.error)).toEqual([
    expect.objectContaining({ reason: "unknown_purpose", retried: true }),
  ]);

  // Not before its time: a sync right away does not offer it again.
  let calls = h.core.callCount;
  await h.ce.sync();
  expect(h.core.calls.slice(calls)).not.toContain("POST /v1/events");

  // Later it is offered again; core still refuses, and the next wait is longer.
  h.clock.advance(61_000);
  calls = h.core.callCount;
  expect(await h.ce.sync()).toMatchObject({ rejected: 1 });
  expect(h.core.calls.slice(calls)).toContain("POST /v1/events");
  h.clock.advance(61_000);
  calls = h.core.callCount;
  await h.ce.sync();
  expect(h.core.calls.slice(calls)).not.toContain("POST /v1/events");
  // Reported when the refusal was new, not at every attempt.
  expect(h.errors).toHaveLength(1);

  // Once core knows the purpose, the event is stored and both sides agree.
  h.core.refusedPurposes.clear();
  h.clock.advance(120_000);
  expect(await h.ce.sync()).toMatchObject({ ok: true, complete: true, sent: 1, rejected: 0 });
  expect(h.core.eventIds(ALICE)).toEqual([event.id]);
  expect((await h.ce.status()).outbox).toEqual({ pending: 0, retrying: 0, rejected: 0 });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
});

test("a refusal that never passes becomes final after the reconciliation limit", async () => {
  const h = await harness({ reconciliationLimitMs: 24 * 60 * 60 * 1000 });
  await h.ce.sync();
  h.core.refusedPurposes.add(NEWSLETTER);
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await h.ce.sync();
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  h.clock.advance(25 * 60 * 60 * 1000);
  await h.ce.sync();
  expect((await h.ce.status()).outbox).toEqual({ pending: 0, retrying: 0, rejected: 1 });
  // The sync just completed, so the reconciliation limit is not what switches the purpose off:
  // the refused consent no longer counts.
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({
    entitled: false,
    reason: "consent_missing",
  });
});

test("an event marked refused that core holds after all counts again", async () => {
  const h = await harness();
  await h.ce.sync();
  h.core.forbiddenPurposes.add(NEWSLETTER);
  const event = await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await h.ce.sync();
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);

  // Core has the event after all (an operator repaired it, or it arrived by another route).
  h.core.events.set(event.id, event);
  expect(await h.ce.sync()).toMatchObject({ ok: true, complete: true });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  expect((await h.ce.status()).outbox).toEqual({ pending: 0, retrying: 0, rejected: 0 });
  expect((await h.ce.sync()).subjects).toBe(0);
});

test("subjects with refused events neither starve the others nor block reconciliation", async () => {
  const h = await harness({ maxSubjectsPerSync: 2 });
  await h.ce.sync();
  // Three organisations whose consent core keeps refusing; more than one run exchanges.
  h.core.refusedPurposes.add(SUMMARIES);
  for (const org of ["org:example/o1", "org:example/o2", "org:example/o3"]) {
    await h.ce.grant({ subject: org, actor: ALICE, purpose: SUMMARIES });
  }
  await h.ce.grant({ subject: BOB, purpose: NEWSLETTER });
  await h.ce.sync();
  // Bob withdraws in core's dashboard; the poke is lost.
  h.clock.advance(600_000);
  await h.core.record(coreEvent(h, "withdrawn", BOB, NEWSLETTER));

  const run = await h.ce.sync();
  expect(run).toMatchObject({ ok: true, complete: true, received: 1, subjects: 1 });
  expect(await h.ce.decide(BOB, NEWSLETTER)).toMatchObject({ reason: "consent_withdrawn" });
  expect((await h.ce.status()).reconciledAt).toBe(toTimestamp(h.clock.now()));
});

test("a run that leaves subjects over goes on where it stopped", async () => {
  const h = await harness({ maxSubjectsPerSync: 2 });
  await h.ce.sync();
  const subjects = ["a", "b", "c", "d", "e"].map((name) => `person:example/${name}`);
  for (const subject of subjects) await h.core.record(coreEvent(h, "granted", subject, NEWSLETTER));
  expect(await h.ce.sync()).toMatchObject({ complete: false, subjects: 2, received: 2 });
  expect(await h.ce.sync()).toMatchObject({ complete: false, subjects: 2, received: 2 });
  expect(await h.ce.sync()).toMatchObject({ complete: true, subjects: 1, received: 1 });
  for (const subject of subjects) expect(await h.ce.entitled(subject, NEWSLETTER)).toBe(true);
});

test("an event whose ID does not match its content is not accepted from core", async () => {
  const h = await harness();
  await h.ce.sync();
  const genuine = await h.core.record(coreEvent(h, "granted", BOB, NEWSLETTER));
  h.core.events.set(genuine.id, { ...genuine, occurredAt: toTimestamp(h.clock.now() + 5) });

  const result = await h.ce.sync();
  expect(result.ok).toBe(false);
  expect(result.error).toBeInstanceOf(CoreResponseError);
  expect(await h.ce.events(BOB)).toEqual([]);
  expect(await h.ce.entitled(BOB, NEWSLETTER)).toBe(false);
});

test("a manifest that is not what its hash says is not accepted from core", async () => {
  const h = await harness();
  await h.ce.sync();
  const other = (await generate({ [NEWSLETTER]: 2 })).manifest;
  h.core.published = {
    manifest: other,
    hash: asHash(`sha256:${"0".repeat(64)}`),
    publishedAt: toTimestamp(h.clock.now()),
  };
  const result = await h.ce.sync();
  expect(result.ok).toBe(false);
  expect((await h.ce.status()).manifest).toBe(await hashManifest(h.generated.manifest));
});

test("a run that cannot exchange every subject is not complete", async () => {
  const h = await harness({ maxSubjectsPerSync: 1 });
  await h.ce.sync();
  h.clock.advance(1000);
  await h.core.record(coreEvent(h, "granted", ALICE, NEWSLETTER));
  await h.core.record(coreEvent(h, "granted", BOB, NEWSLETTER));

  const reconciledBefore = (await h.ce.status()).reconciledAt;
  const partial = await h.ce.sync();
  expect(partial).toMatchObject({ ok: true, complete: false, subjects: 1 });
  expect((await h.ce.status()).reconciledAt).toBe(reconciledBefore);
  const rest = await h.ce.sync();
  expect(rest).toMatchObject({ ok: true, complete: true, subjects: 1 });
  expect((await h.ce.status()).reconciledAt).toBe(toTimestamp(h.clock.now()));
});

test("the outbox survives a rejected token: nothing is dropped on an error answer", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  // Another instance signs with a key core does not know.
  const { signingKey } = await harness();
  const stranger = h.another({ signingKey });
  const result = await stranger.sync();
  expect(result.ok).toBe(false);
  expect(result.error).toMatchObject({ status: 401, code: "unauthorized" });
  expect((await h.ce.status()).outbox.pending).toBe(1);
});
