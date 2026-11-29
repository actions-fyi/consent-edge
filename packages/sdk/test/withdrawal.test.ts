import { toTimestamp, type EventInput } from "@consentedge/schema";
import { expect, test } from "vitest";
import { MissingCallbackError, type DeletionContext } from "../src/index.ts";
import { ACME, ALICE, APP_BASE, BOB, harness, NEWSLETTER, SUMMARIES } from "./support/fixtures.ts";

function withdrawalAtCore(subject: string, purpose: string, at: number): EventInput {
  return {
    v: 0,
    type: "withdrawn",
    subject,
    actor: subject,
    authority: ["consent.manage"],
    purpose,
    revision: 1,
    occurredAt: toTimestamp(at),
    origin: "core",
  };
}

test("a withdrawal arriving from core switches the purpose off and triggers deletion", async () => {
  const deleted: DeletionContext[] = [];
  const h = await harness({ deletion: { [NEWSLETTER]: (context) => void deleted.push(context) } });
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await h.ce.sync();
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  // The user withdraws in the user dashboard: core stores the event and pokes the app.
  h.clock.advance(60 * 60 * 1000);
  const withdrawn = await h.core.record(withdrawalAtCore(ALICE, NEWSLETTER, h.clock.now()));
  const poke = await h.core.signedRequest("POST", `${APP_BASE}/webhooks`, {
    v: 0,
    id: "wh_1",
    sentAt: toTimestamp(h.clock.now()),
    type: "sync.poke",
    subjects: [ALICE],
  });
  const response = await h.ce.handler({ basePath: "/consentedge" })(poke);
  expect(response.status).toBe(204);

  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({
    entitled: false,
    reason: "consent_withdrawn",
  });
  expect(deleted).toEqual([
    {
      subject: ALICE,
      purpose: NEWSLETTER,
      reason: "withdrawn",
      event: withdrawn.id,
      // Only the data stored for this purpose alone is named for deletion.
      exclusive: [{ store: "d1:newsletter", subjectKey: "user_id", items: ["contact.email"] }],
      shared: [{ store: "d1:profile", subjectKey: "user_id", items: ["contact.email"] }],
    },
  ]);

  // The deletion is carried out once.
  await h.ce.scheduled();
  expect(deleted).toHaveLength(1);
});

test("a withdrawal found by the scheduled sync has the same effect", async () => {
  const deleted: string[] = [];
  const h = await harness({
    deletion: { [NEWSLETTER]: ({ subject }) => void deleted.push(subject) },
  });
  await h.ce.sync();
  await h.ce.grant({ subject: BOB, purpose: NEWSLETTER });
  await h.ce.sync();
  h.clock.advance(60 * 60 * 1000);
  await h.core.record(withdrawalAtCore(BOB, NEWSLETTER, h.clock.now()));

  const run = await h.ce.scheduled();
  expect(run.sync).toMatchObject({ ok: true, received: 1 });
  expect(run.sync.deletions).toMatchObject({ done: 1, failed: 0 });
  expect(await h.ce.entitled(BOB, NEWSLETTER)).toBe(false);
  expect(deleted).toEqual([BOB]);
});

test("a withdrawal in the app is effective at once and deletes before returning", async () => {
  const deleted: string[] = [];
  const h = await harness({
    deletion: { [NEWSLETTER]: ({ purpose }) => void deleted.push(purpose) },
  });
  await h.ce.sync();
  h.core.reachable = false;
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  h.clock.advance(1000);
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER });
  expect(deleted).toEqual([NEWSLETTER]);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);
});

test("a failing deletion callback is retried until it succeeds", async () => {
  let fail = true;
  let calls = 0;
  const h = await harness({
    deletion: {
      [NEWSLETTER]: () => {
        calls++;
        if (fail) throw new Error("store unavailable");
      },
    },
  });
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  h.clock.advance(1000);
  // The withdrawal stands although the deletion failed.
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);
  expect(calls).toBe(1);
  expect(h.errors.map((failure) => failure.area)).toEqual(["deletion"]);

  expect(await h.ce.processDeletions()).toMatchObject({ done: 0, failed: 1 });
  fail = false;
  expect(await h.ce.processDeletions()).toMatchObject({ done: 1, failed: 0 });
  expect(await h.ce.processDeletions()).toMatchObject({ done: 0, failed: 0 });
  expect(calls).toBe(3);
});

test("a deferred deletion is dropped when the subject grants again in the meantime", async () => {
  const deleted: string[] = [];
  const h = await harness({
    deletion: { [NEWSLETTER]: ({ purpose }) => void deleted.push(purpose) },
  });
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  h.clock.advance(1000);
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER, deferDeletion: true });
  // Beyond the skew window, a new grant counts again (protocol §6).
  h.clock.advance(10 * 60 * 1000);
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  expect(await h.ce.processDeletions()).toMatchObject({ done: 0, superseded: 1 });
  expect(deleted).toEqual([]);
});

test("a withdrawal for a purpose that keeps data and has no deletion callback stays owed and is reported", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ACME, actor: ALICE, purpose: SUMMARIES });
  h.clock.advance(1000);
  await h.ce.withdraw({ subject: ACME, actor: ALICE, purpose: SUMMARIES, deferDeletion: true });
  // `d1:summaries` keeps `repo.summary` for this purpose alone and nothing can delete it: the
  // order is not closed as if it were done.
  expect(await h.ce.processDeletions()).toMatchObject({
    unhandled: 1,
    withoutCallback: 0,
    done: 0,
  });
  expect(h.errors).toHaveLength(1);
  expect(h.errors[0]).toMatchObject({ area: "deletion" });
  expect(h.errors[0]?.error).toBeInstanceOf(MissingCallbackError);
  expect(h.errors[0]?.error).toMatchObject({ callback: "deletion", names: [SUMMARIES] });
  expect(await h.ce.processDeletions()).toMatchObject({ unhandled: 1 });

  // Once the app registers the callback, the deletion is carried out.
  const deleted: string[] = [];
  const fixed = h.another({
    deletion: { [SUMMARIES]: ({ subject }) => void deleted.push(subject) },
  });
  expect(await fixed.processDeletions()).toMatchObject({ done: 1 });
  expect(deleted).toEqual([ACME]);
});

test("a purpose that keeps nothing for itself alone needs no deletion callback", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.object({ subject: ALICE, purpose: "example/analytics", deferDeletion: true });
  expect(await h.ce.processDeletions()).toMatchObject({ withoutCallback: 1, done: 0 });
  expect(await h.ce.processDeletions()).toMatchObject({ withoutCallback: 0 });
  expect(h.errors).toEqual([]);
});

test("an objection ends a legitimate-interest purpose and triggers its deletion", async () => {
  const reasons: string[] = [];
  const purpose = "example/analytics";
  const h = await harness({ deletion: { [purpose]: ({ reason }) => void reasons.push(reason) } });
  await h.ce.sync();
  expect(await h.ce.entitled(ALICE, purpose)).toBe(true);
  await h.ce.object({ subject: ALICE, purpose });
  expect(await h.ce.decide(ALICE, purpose)).toMatchObject({ entitled: false, reason: "objected" });
  expect(reasons).toEqual(["objected"]);
});
