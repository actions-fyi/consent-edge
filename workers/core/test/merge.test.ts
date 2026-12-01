/**
 * Identity merge (protocol §7): an anonymous visitor signs in. A merge only carries positives,
 * is its own record, and asks the user where the two sides disagree.
 */
import { mergeAnswerRecord, hashProof, signConsentReceipt } from "@consentedge/schema";
import type { EventInput, PolicyVersion } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import {
  approve,
  at,
  consent,
  inForce,
  observe,
  privacyMd,
  proofOf,
  sendEvents,
  setUp,
  stateOf,
  withdrawal,
  type Json,
} from "./support/fixtures.ts";
import {
  callJson,
  clearRecords,
  gateSigner,
  registerApp,
  siteOrigin,
  testStore,
} from "./support/harness.ts";

const APP = "app-merge";
const VISITOR = "device:visitor-9";
const ACCOUNT = `person:${APP}/42`;

beforeEach(async () => {
  await clearRecords();
  await registerApp(APP);
  await registerApp("app-b");
  await setUp();
});

function merge(body: Record<string, unknown> = {}, gate: "app-merge" | "app-b" = APP) {
  return callJson<Json>(`/v1/apps/${APP}/merges`, {
    gate,
    body: { anonymous: VISITOR, account: ACCOUNT, occurredAt: at(-100), ...body },
  });
}

const events = async (subject: string) => (await testStore()).subjectEvents(APP, subject);

/** The answer to a merge's conflicts as the middleware makes it after asking the user. */
async function answerOf(
  version: PolicyVersion,
  conflicts: Json[],
  granted: string[],
  change: (event: EventInput & { type: "consent" }) => void = () => {},
) {
  const proof = proofOf({ surface: "merge_prompt", button: "confirm" });
  const event = mergeAnswerRecord({
    account: ACCOUNT,
    conflicts: conflicts as never,
    answers: conflicts.map((conflict) => ({
      declaration: conflict["declaration"] as string,
      granted: granted.includes(conflict["declaration"] as string),
    })),
    current: version,
    proof: await hashProof(proof),
    occurredAt: at(-50),
    origin: "gate",
  });
  change(event);
  const receipt = await signConsentReceipt(event, {
    ...(await gateSigner(APP)),
    issuer: siteOrigin(APP),
  });
  return { event, proof, receipt };
}

test("without conflicts the visitor's grants are carried, in one record of their own", async () => {
  const version = await inForce(APP);
  const given = at(-60_000);
  const consentId = await consent(APP, version, {
    subject: VISITOR,
    granted: ["newsletter"],
    occurredAt: given,
  });
  expect((await stateOf(APP, ACCOUNT)).consentVersion).toBe(0);

  const merged = await merge();
  expect(merged.status).toBe(200);
  expect(merged.body["status"]).toBe("merged");
  expect(merged.body["events"]).toHaveLength(1);
  expect(merged.body["events"][0]).toMatchObject({
    type: "merged",
    subject: ACCOUNT,
    actor: ACCOUNT,
    origin: "gate",
    from: VISITOR,
    carried: {
      newsletter: {
        revision: 1,
        version: version.number,
        policy: version.root,
        consent: consentId,
        givenAt: given,
      },
    },
    // The merge carries the answered version: its number and root, when, what was presented,
    // and what the account takes over as declined.
    answered: {
      version: version.number,
      policy: version.root,
      at: given,
      presented: ["analytics", "newsletter"],
      declined: ["analytics"],
    },
  });
  // The account counts as having answered that version: what the visitor declined stays
  // declined and is not asked again.
  expect(merged.body["state"]).toMatchObject({
    subject: ACCOUNT,
    consentVersion: 1,
    answered: { version: version.number, at: given },
    presented: ["analytics", "newsletter"],
    grants: {
      // The validity still counts from the visitor's consent.
      newsletter: { state: "granted", since: given },
      analytics: { state: "declined" },
    },
  });
  // Nothing earlier is rewritten, and nothing is recorded for the visitor.
  expect((await events(VISITOR)).map((event) => event.type)).toEqual(["consent"]);
  expect((await events(ACCOUNT)).map((event) => event.type)).toEqual(["merged"]);

  // A repeated request for the same pair answers the same and records nothing.
  const again = await merge({ occurredAt: at() });
  expect(again.body["events"]).toEqual(merged.body["events"]);
  expect(await events(ACCOUNT)).toHaveLength(1);
});

test("a merge with nothing to carry is still recorded: it links the two identities", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: VISITOR, granted: [] });
  const merged = await merge();
  expect(merged.body).toMatchObject({
    status: "merged",
    events: [
      {
        type: "merged",
        carried: {},
        answered: { version: version.number, declined: ["analytics", "newsletter"] },
      },
    ],
  });
  // The visitor answered and declined: the account has answered too, and is not asked again.
  expect(merged.body["state"].grants["newsletter"].state).toBe("declined");
  expect(merged.body["state"].answered.version).toBe(version.number);
});

test("a visitor that never answered carries no answer: the account has answered nothing", async () => {
  await inForce(APP);
  const merged = await merge();
  expect(merged.body["status"]).toBe("merged");
  expect(merged.body["events"][0]).not.toHaveProperty("answered");
  expect(merged.body["state"]).toMatchObject({ answered: null, presented: [] });
  expect(merged.body["state"].grants["newsletter"].state).toBe("none");
});

test("a visitor that answered an old version: the account has answered that version, not the one in force", async () => {
  const first = await inForce(APP);
  const given = at(-60_000);
  await consent(APP, first, { subject: VISITOR, granted: [], occurredAt: given });
  const second = await inForce(
    APP,
    privacyMd(APP, { intro: "Questions go to {{contact.name}}. Write to us." }),
  );
  expect(second.number).toBeGreaterThan(first.number);
  const merged = await merge();
  expect(merged.body["events"][0].answered).toMatchObject({
    version: first.number,
    policy: first.root,
    at: given,
  });
  // "Answered an old version" is told from "never answered anything": the state names the old
  // version, and nothing was presented for the version in force.
  expect(merged.body["state"]).toMatchObject({
    policyVersion: second.number,
    answered: { version: first.number, at: given },
    presented: [],
  });
});

test("a decline of the visitor never stands against a grant or a withdrawal of the account", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: VISITOR, granted: [], occurredAt: at(-9000) });
  const own = at(-5000);
  await consent(APP, version, { subject: ACCOUNT, granted: ["newsletter"], occurredAt: own });
  const merged = await merge();
  // The account answered `analytics` itself (declined) and granted `newsletter`: nothing moves.
  expect(merged.body["events"][0].answered.declined).toEqual([]);
  expect(merged.body["state"].grants["newsletter"]).toMatchObject({ state: "granted", since: own });
});

test("both sides granted the same: nothing moves", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: VISITOR, granted: ["newsletter"], occurredAt: at(-9000) });
  const own = at(-5000);
  await consent(APP, version, { subject: ACCOUNT, granted: ["newsletter"], occurredAt: own });
  const merged = await merge();
  expect(merged.body["events"][0].carried).toEqual({});
  expect(merged.body["state"].grants["newsletter"]).toMatchObject({ state: "granted", since: own });
});

test("a withdrawal on one side and a grant on the other is a conflict: the user is asked", async () => {
  const version = await inForce(APP);
  await consent(APP, version, {
    subject: VISITOR,
    granted: ["newsletter", "analytics"],
    occurredAt: at(-9000),
  });
  await consent(APP, version, {
    subject: ACCOUNT,
    granted: ["analytics"],
    offered: ["analytics"],
    occurredAt: at(-8000),
  });
  await sendEvents([withdrawal(APP, ACCOUNT, ["newsletter"], "gate", at(-7000))], { gate: APP });

  const asked = await merge();
  expect(asked.status).toBe(200);
  expect(asked.body).toEqual({
    status: "conflict",
    conflicts: [
      {
        declaration: "newsletter",
        kind: "withdrawal_against_grant",
        anonymous: "granted",
        account: "withdrawn",
      },
    ],
    carry: [],
  });
  // Nothing was recorded.
  expect((await events(ACCOUNT)).map((event) => event.type)).toEqual(["consent", "withdrawn"]);

  // The user says yes. The answer is a new consent that supersedes both sides.
  const answer = await answerOf(version, asked.body["conflicts"], ["newsletter"]);
  const merged = await merge({ answer });
  expect(merged.status).toBe(200);
  expect(merged.body["status"]).toBe("merged");
  expect(merged.body["events"].map((event: Json) => event["type"])).toEqual(["merged", "consent"]);
  expect(merged.body["events"][1]).toMatchObject({
    subject: ACCOUNT,
    offered: { newsletter: { revision: 1 } },
    granted: ["newsletter"],
  });
  expect(merged.body["state"].grants).toMatchObject({
    newsletter: { state: "granted" },
    analytics: { state: "granted" },
  });
  // The answer has its own proof, of the merge prompt.
  const store = await testStore();
  const proof = await store.getProof(APP, merged.body["events"][1].id);
  expect(proof?.proof.surface).toBe("merge_prompt");
  // Sending the answer again changes nothing.
  const again = await merge({ answer });
  expect(again.body["events"].map((event: Json) => event["id"])).toEqual(
    merged.body["events"].map((event: Json) => event["id"]),
  );
  expect(await events(ACCOUNT)).toHaveLength(4);
});

test("the user may also say no: the withdrawal stands, by a newer record", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: ACCOUNT, granted: ["newsletter"], occurredAt: at(-9000) });
  await consent(APP, version, { subject: VISITOR, granted: ["newsletter"], occurredAt: at(-8000) });
  await sendEvents([withdrawal(APP, VISITOR, ["newsletter"], "gate", at(-7000))], { gate: APP });
  const asked = await merge();
  expect(asked.body["conflicts"]).toMatchObject([
    { declaration: "newsletter", anonymous: "withdrawn", account: "granted" },
  ]);
  const merged = await merge({ answer: await answerOf(version, asked.body["conflicts"], []) });
  expect(merged.body["state"].grants["newsletter"].state).toBe("declined");
});

test("the two sides answered different policy versions: the user is asked what they mean", async () => {
  const first = await inForce(APP);
  await consent(APP, first, { subject: VISITOR, granted: ["newsletter"], occurredAt: at(-9000) });
  await observe(APP, privacyMd(APP, { newsletter: "A newer text." }));
  const second = (await approve(APP, 2)).body.version;
  await consent(APP, second, {
    subject: ACCOUNT,
    offered: ["analytics"],
    granted: ["analytics"],
    occurredAt: at(-5000),
  });
  const asked = await merge();
  expect(asked.body).toMatchObject({
    status: "conflict",
    conflicts: [{ declaration: "newsletter", kind: "different_versions" }],
  });
  const merged = await merge({
    answer: await answerOf(second, asked.body["conflicts"], ["newsletter"]),
  });
  expect(merged.body["status"]).toBe("merged");
  expect(merged.body["state"]).toMatchObject({
    answered: { version: 2 },
    grants: { newsletter: { state: "granted" }, analytics: { state: "granted" } },
  });
});

test("an answer must fit the conflicts, carry a proof that verifies, and come from this site", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: VISITOR, granted: ["newsletter"], occurredAt: at(-9000) });
  await sendEvents([withdrawal(APP, ACCOUNT, ["newsletter"], "gate", at(-7000))], { gate: APP });
  const { conflicts } = (await merge()).body;

  // An answer about another declaration than the one asked.
  const other = await answerOf(version, [{ ...conflicts[0], declaration: "analytics" }], []);
  expect((await merge({ answer: other })).body["code"]).toBe("answer_mismatch");
  // An answer dated before the merge.
  const early = await answerOf(version, conflicts, [], (event) => (event.occurredAt = at(-5000)));
  expect((await merge({ answer: early })).body["code"]).toBe("answer_before_merge");
  // A proof that is not the one the record names.
  const good = await answerOf(version, conflicts, ["newsletter"]);
  const swapped = await merge({ answer: { ...good, proof: proofOf({ activation: "keyboard" }) } });
  expect(swapped.status).toBe(422);
  expect(swapped.body["type"]).toBe("urn:consentedge:problem:invalid_proof");
  // A receipt for another record.
  const forged = await merge({ answer: { ...good, receipt: other.receipt } });
  expect(forged.body).toMatchObject({ code: "receipt" });
  // Nothing of all this was recorded: no merge without its answer.
  expect((await events(ACCOUNT)).map((event) => event.type)).toEqual(["withdrawn"]);

  // An answer where nothing was asked is refused as well.
  await clearRecords();
  await registerApp(APP);
  await setUp();
  const fresh = await inForce(APP);
  await consent(APP, fresh, { subject: VISITOR, granted: ["newsletter"] });
  const unasked = await answerOf(fresh, conflicts, ["newsletter"]);
  expect((await merge({ answer: unasked })).body["code"]).toBe("nothing_to_answer");
});

test("a merge needs a policy in force, a device and a person of this app, and this app's middleware", async () => {
  expect((await merge()).status).toBe(409);
  await inForce(APP);
  expect((await merge({ anonymous: ACCOUNT })).status).toBe(400);
  expect((await merge({ account: VISITOR })).status).toBe(400);
  expect((await merge({ account: `org:${APP}/acme` })).status).toBe(400);
  const foreignAccount = await merge({ account: "person:app-b/42" });
  expect(foreignAccount.status).toBe(403);
  expect((await merge({}, "app-b")).status).toBe(403);
  const byServer = await callJson(`/v1/apps/${APP}/merges`, {
    as: APP,
    body: { anonymous: VISITOR, account: ACCOUNT, occurredAt: at() },
  });
  expect(byServer.status).toBe(403);
  expect(await events(ACCOUNT)).toEqual([]);
  // An app cannot record a merge through event intake either.
  const [result] = await sendEvents(
    [
      {
        v: 0,
        type: "merged",
        app: APP,
        subject: ACCOUNT,
        actor: ACCOUNT,
        authority: ["consent.manage"],
        occurredAt: at(-10),
        origin: "gate",
        from: VISITOR,
        carried: {},
      },
    ],
    { gate: APP },
  );
  expect(result).toMatchObject({ status: "rejected", reason: "origin_not_allowed" });
});

test("a merge is not dated ahead of now", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: VISITOR, granted: ["newsletter"], occurredAt: at(-900) });
  const decade = 10 * 365 * 24 * 60 * 60 * 1000;
  const future = await merge({ occurredAt: at(decade) });
  expect(future.status).toBe(422);
  expect(future.body["code"]).toBe("in_the_future");
  expect((await events(ACCOUNT)).filter((event) => event.type === "merged")).toEqual([]);
  // Dated now, it is recorded, and a later withdrawal of what it carried takes effect.
  expect((await merge()).body["status"]).toBe("merged");
  await sendEvents([withdrawal(APP, ACCOUNT, ["newsletter"], "gate", at(-10))], { gate: APP });
  expect((await stateOf(APP, ACCOUNT)).grants["newsletter"]?.state).toBe("withdrawn");
});

test("a visitor is linked to one account only", async () => {
  const version = await inForce(APP);
  await consent(APP, version, { subject: VISITOR, granted: ["newsletter"], occurredAt: at(-900) });
  expect((await merge()).body["status"]).toBe("merged");
  const other = `person:${APP}/72`;
  const second = await merge({ account: other });
  expect(second.status).toBe(409);
  expect(second.body["code"]).toBe("already_merged");
  // The second person never consented.
  expect(await events(other)).toEqual([]);
  expect((await stateOf(APP, other)).grants["newsletter"]?.state).toBe("none");
  // The first account's merge is still answered as merged.
  expect((await merge()).body["status"]).toBe("merged");
});
