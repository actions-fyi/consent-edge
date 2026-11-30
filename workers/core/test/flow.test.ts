/**
 * The whole path of the app-owned policy model: the middleware reports the policy, the privacy
 * contact approves it, it comes into force, a visitor consents with a proof, and the state
 * follows every later record.
 */
import { hashPolicy, parsePrivacyMd, verifyProof } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import {
  approve,
  at,
  consent,
  consentOf,
  inForce,
  observe,
  privacyMd,
  sendConsent,
  sendEvents,
  setUp,
  stateOf,
  VARIABLES,
  withdrawal,
  type Json,
} from "./support/fixtures.ts";
import {
  callAdmin,
  callJson,
  clearRecords,
  controlApp,
  registerApp,
  testStore,
  waitForReceived,
} from "./support/harness.ts";

const APP = "app-flow";

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  await setUp();
});

test("policy observed, pending, approved, in force, consent with proof, state", async () => {
  const content = privacyMd(APP);
  // Before anything is in force there is nothing to serve and nothing to consent to.
  expect((await callJson(`/v1/apps/${APP}/policy`, { gate: APP })).status).toBe(404);
  expect((await stateOf(APP, "device:visitor-1")).policyVersion).toBeNull();

  const observed = await observe(APP, content);
  expect(observed.status).toBe(201);
  expect(observed.body.status).toBe("created");
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) throw new Error("fixture");
  expect(observed.body.version).toMatchObject({
    app: APP,
    number: 1,
    source: "served",
    state: "pending",
    root: await hashPolicy(parsed.policy),
    variables: null,
    comparedWith: null,
    tier: "additive",
    approvedAt: null,
    effectiveAt: null,
  });
  // Pending is not in force: the app keeps working with what was approved before, here nothing.
  expect((await callJson(`/v1/apps/${APP}/policy`, { gate: APP })).status).toBe(404);

  const approved = await approve(APP, 1);
  expect(approved.status).toBe(200);
  expect(approved.body.version).toMatchObject({
    number: 1,
    state: "in_force",
    variables: VARIABLES,
  });

  const served = await callJson<Json>(`/v1/apps/${APP}/policy`, { gate: APP });
  expect(served.status).toBe(200);
  expect(served.body["content"]).toBe(content);
  expect(served.body["pending"]).toBeNull();
  expect(served.body["version"].variables).toEqual(VARIABLES);

  // The app is told, by a signed webhook.
  const webhook = await waitForReceived(
    APP,
    (request) => request.path === "/webhooks" && request.body?.["type"] === "policy.in_force",
  );
  expect(webhook.signature).toBe("ok");
  expect(webhook.body).toMatchObject({
    app: APP,
    number: 1,
    root: observed.body.version.root,
    tier: "additive",
  });

  const built = await consentOf(APP, approved.body.version, { subject: "device:visitor-1" });
  expect(verifyProof(built.proof).ok).toBe(true);
  const recorded = await sendConsent(APP, built);
  expect(recorded.status).toBe(201);
  expect(recorded.body).toMatchObject({ id: built.id, status: "stored" });
  expect(recorded.body["state"]).toMatchObject({
    subject: "device:visitor-1",
    policyVersion: 1,
    consentVersion: 1,
    answered: { version: 1, at: built.event.occurredAt },
    grants: {
      newsletter: { state: "granted", revision: 1, since: built.event.occurredAt },
      analytics: { state: "declined" },
    },
  });
  // The same record again changes nothing.
  const again = await sendConsent(APP, built);
  expect(again.status).toBe(200);
  expect(again.body["status"]).toBe("duplicate");
  expect(again.body["state"].consentVersion).toBe(1);

  // The proof is kept beside the record, not in it.
  const store = await testStore();
  const [event] = await store.subjectEvents(APP, "device:visitor-1");
  expect(event).toMatchObject({ id: built.id, type: "consent", proof: built.event.proof });
  expect(JSON.stringify(event)).not.toContain(built.proof.trace);
  expect((await store.getProof(APP, built.id))?.proof).toEqual(built.proof);

  // The app learns of the record by a poke.
  await waitForReceived(
    APP,
    (request) => request.path === "/webhooks" && request.body?.["type"] === "sync.poke",
  );
});

test("a withdrawal takes effect at once, and a later consent grants again", async () => {
  const version = await inForce(APP);
  const subject = "device:visitor-2";
  await consent(APP, version, {
    subject,
    granted: ["newsletter", "analytics"],
    occurredAt: at(-9000),
  });
  expect((await stateOf(APP, subject)).grants).toMatchObject({
    newsletter: { state: "granted" },
    analytics: { state: "granted" },
  });

  const [result] = await sendEvents([withdrawal(APP, subject, ["analytics"], "gate", at(-5000))], {
    gate: APP,
  });
  expect(result?.status).toBe("stored");
  const after = await stateOf(APP, subject);
  expect(after.consentVersion).toBe(2);
  expect(after.grants).toMatchObject({
    newsletter: { state: "granted" },
    analytics: { state: "withdrawn" },
  });

  // The latest record decides: also a grant only seconds after the withdrawal.
  await consent(APP, version, {
    subject,
    offered: ["analytics"],
    granted: ["analytics"],
    occurredAt: at(-1000),
  });
  const regranted = await stateOf(APP, subject);
  expect(regranted.consentVersion).toBe(3);
  expect(regranted.grants["analytics"]?.state).toBe("granted");
});

test("a consent expires after the site's validity, by default twelve months", async () => {
  const version = await inForce(APP);
  const day = 86_400_000;
  // Records may be dated in the past: the middleware sends them after the response.
  await consent(APP, version, { subject: "device:old", occurredAt: at(-366 * day) });
  await consent(APP, version, { subject: "device:recent", occurredAt: at(-364 * day) });
  expect((await stateOf(APP, "device:old")).grants["newsletter"]?.state).toBe("expired");
  expect((await stateOf(APP, "device:recent")).grants["newsletter"]?.state).toBe("granted");

  // The validity is one per site, and the deployer sets it.
  await registerApp(APP, undefined, { validity: "P30D" });
  await consent(APP, version, { subject: "device:month", occurredAt: at(-31 * day) });
  await consent(APP, version, { subject: "device:week", occurredAt: at(-7 * day) });
  expect((await stateOf(APP, "device:month")).grants["newsletter"]?.state).toBe("expired");
  expect((await stateOf(APP, "device:week")).grants["newsletter"]?.state).toBe("granted");
  expect((await stateOf(APP, "device:recent")).grants["newsletter"]?.state).toBe("expired");
});

test("until a new version is approved the previous one stays in force", async () => {
  const first = await inForce(APP);
  await consent(APP, first, { subject: "device:v" });

  const changed = privacyMd(APP, { newsletter: "We send you our newsletter every week." });
  const observed = await observe(APP, changed);
  expect(observed.body).toMatchObject({
    status: "created",
    version: { number: 2, state: "pending", tier: "editorial", comparedWith: 1 },
  });
  const served = await callJson<Json>(`/v1/apps/${APP}/policy`, { as: APP });
  expect(served.body["version"].number).toBe(1);
  expect(served.body["pending"]).toBe(2);
  expect((await stateOf(APP, "device:v")).policyVersion).toBe(1);

  expect((await approve(APP, 2)).body.version.state).toBe("in_force");
  const versions = await callJson<{ versions: { number: number; state: string }[] }>(
    `/v1/apps/${APP}/policy/versions`,
    { gate: APP },
  );
  expect(versions.body.versions.map(({ number, state }) => [number, state])).toEqual([
    [2, "in_force"],
    [1, "superseded"],
  ]);
  // Nothing is discarded: the first version still has its text.
  const kept = await callJson<Json>(`/v1/apps/${APP}/policy/versions/1`, {
    gate: APP,
  });
  expect(kept.body["content"]).toBe(privacyMd(APP));
  // An editorial change leaves the grant standing, against the new version.
  const state = await stateOf(APP, "device:v");
  expect(state.policyVersion).toBe(2);
  expect(state.grants["newsletter"]?.state).toBe("granted");
  expect(state.answered?.version).toBe(1);
});

test("a breaking change of a declaration makes its grants outdated", async () => {
  const first = await inForce(APP);
  await consent(APP, first, { subject: "device:v", granted: ["newsletter", "analytics"] });
  const wider = privacyMd(APP, { newsletterRevision: 2, newsletterLines: ["recipients: mailer"] });
  const observed = await observe(APP, wider);
  expect(observed.body.version).toMatchObject({ number: 2, tier: "breaking" });
  await approve(APP, 2);
  const state = await stateOf(APP, "device:v");
  expect(state.grants["newsletter"]).toMatchObject({ state: "outdated", revision: 1 });
  expect(state.grants["analytics"]?.state).toBe("granted");

  const pending = await callAdmin<Json>(`/apps/${APP}/policy/versions/2`);
  expect(pending.body["comparison"].askAgain).toEqual(["newsletter"]);
});
