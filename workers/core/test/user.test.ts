/**
 * The user API of the privacy portal: choices per declaration grouped by category, explicit
 * grants with a proof, active withdrawal, versions, and who may do what.
 */
import { verifyConsentReceipt } from "@consentedge/schema";
import type { Jwks } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { USER_WRITES_PER_HOUR } from "../src/routes/user.ts";
import {
  approve,
  at,
  consent,
  inForce,
  observe,
  privacyMd,
  proofOf,
  setUp,
  stateOf,
  type Json,
} from "./support/fixtures.ts";
import {
  call,
  callUser,
  clearRecords,
  controlApp,
  identityToken,
  registerApp,
  testStore,
  userSession,
  waitForReceived,
  type Identity,
} from "./support/harness.ts";

const APP = "app-portal";
const PERSON = `person:${APP}/u1`;
const U1: Identity = { app: APP, user: "u1" };
const CALIFORNIA = { country: "US", regionCode: "CA" };
const PROOF = proofOf({ surface: "portal", button: "confirm" });

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  await setUp();
});

const declarationsOf = (body: Json) =>
  Object.fromEntries(
    (body["categories"] as Json[]).flatMap((category) =>
      (category["declarations"] as Json[]).map((declaration) => [declaration["id"], declaration]),
    ),
  );

test("choices are listed per declaration, grouped by category, with the text of each block", async () => {
  const session = await userSession(U1);
  // Before a policy is in force there is nothing to choose.
  const empty = await callUser<Json>("/choices", session);
  expect(empty.body).toMatchObject({ policy: null, categories: [], subject: PERSON });

  const version = await inForce(APP);
  await consent(APP, version, { subject: PERSON, granted: ["newsletter"] });
  const { status, body } = await callUser<Json>("/choices", session);
  expect(status).toBe(200);
  expect(body).toMatchObject({
    app: APP,
    subject: PERSON,
    actor: PERSON,
    mayConsent: true,
    gpc: false,
    policy: { number: 1, locale: "en" },
    missing: [],
  });
  expect(body["categories"].map((category: Json) => [category["id"], category["label"]])).toEqual([
    ["necessary", "Necessary"],
    ["functionality", "Functionality"],
    ["measurement", "Measurement"],
  ]);
  const declarations = declarationsOf(body);
  expect(declarations["newsletter"]).toMatchObject({
    optional: true,
    choice: "granted",
    canChoose: true,
    category: "functionality",
  });
  expect(declarations["newsletter"].markdown).toContain("We send you our newsletter.");
  expect(declarations["analytics"]).toMatchObject({ choice: "declined", canChoose: true });
  expect(declarations["account"]).toMatchObject({ optional: false, canChoose: false });
  // consentedge's own section is part of every policy it serves.
  expect(declarations["consentedge"]).toMatchObject({ optional: false, category: "necessary" });
  expect(body["state"].grants["newsletter"].state).toBe("granted");
  expect(body["state"]).toEqual(await stateOf(APP, PERSON));
});

test("an explicit grant needs a proof, is signed by core, and takes effect at once", async () => {
  await inForce(APP);
  const session = await userSession(U1);
  const granted = await callUser<Json>("/consents", session, {
    body: { declarations: ["analytics"], proof: PROOF },
  });
  expect(granted.status).toBe(201);
  expect(granted.body["status"]).toBe("stored");
  expect(granted.body["state"].grants).toMatchObject({
    analytics: { state: "granted" },
    newsletter: { state: "none" },
  });
  const store = await testStore();
  const [event] = await store.subjectEvents(APP, PERSON);
  expect(event).toMatchObject({
    type: "consent",
    origin: "core",
    subject: PERSON,
    actor: PERSON,
    version: 1,
    granted: ["analytics"],
    context: { locale: "en", gpc: false },
  });
  // Offered is exactly what was switched on: nothing else reads as declined. The same is what
  // the portal presented.
  expect(event?.type === "consent" && Object.keys(event.offered)).toEqual(["analytics"]);
  expect(event?.type === "consent" && event.presented).toEqual(["analytics"]);
  expect(granted.body["state"].presented).toEqual(["analytics"]);
  // The proof is kept like any other, with a receipt that verifies against core's key set.
  const proof = await store.getProof(APP, granted.body["id"]);
  expect(proof?.proof).toEqual(PROOF);
  const jwks = (await (await call("/.well-known/jwks.json", { protocol: null })).json()) as Jwks;
  if (!event || !proof) throw new Error("not stored");
  await expect(
    verifyConsentReceipt(proof.receipt, event, jwks, { issuer: "https://core.example" }),
  ).resolves.toMatchObject({ evt: event.id });
  // The app is poked to fetch the record.
  await waitForReceived(
    APP,
    (request) => request.body?.["type"] === "sync.poke" && request.path === "/webhooks",
  );
  // So is the middleware of the site: what the portal records counts there at once.
  const toGate = await waitForReceived(
    APP,
    (request) => request.path === "/.well-known/consentedge/poke",
  );
  expect(toGate).toMatchObject({ method: "POST", signature: "ok" });
  expect(toGate.body?.["subjects"]).toEqual([PERSON]);

  // Without a proof, with a proof of another page, or with one that does not verify: nothing.
  const refusals: [Record<string, unknown>, number][] = [
    [{ declarations: ["newsletter"] }, 400],
    [{ declarations: ["newsletter"], proof: proofOf() }, 422],
    [{ declarations: ["newsletter"], proof: { ...PROOF, policyEnd: 9000 } }, 422],
    [{ declarations: ["newsletter"], proof: { ...PROOF, ip: "203.0.113.5" } }, 400],
    [{ declarations: [], proof: PROOF }, 400],
    [{ declarations: ["ghost"], proof: PROOF }, 422],
    [{ declarations: ["account"], proof: PROOF }, 422],
  ];
  for (const [body, status] of refusals) {
    expect((await callUser("/consents", session, { body })).status, JSON.stringify(body)).toBe(
      status,
    );
  }
  expect(await store.subjectEvents(APP, PERSON)).toHaveLength(1);
});

test("an active withdrawal takes effect at once, and the party can grant again", async () => {
  const version = await inForce(APP);
  await consent(APP, version, {
    subject: PERSON,
    granted: ["newsletter", "analytics"],
    occurredAt: at(-9000),
  });
  const session = await userSession(U1);
  const withdrawn = await callUser<Json>("/withdrawals", session, {
    body: { declarations: ["newsletter"] },
  });
  expect(withdrawn.status).toBe(201);
  expect(withdrawn.body["state"].grants).toMatchObject({
    newsletter: { state: "withdrawn" },
    analytics: { state: "granted" },
  });
  // The middleware and the app read the same state from core at once.
  expect((await stateOf(APP, PERSON)).grants["newsletter"]?.state).toBe("withdrawn");
  await waitForReceived(
    APP,
    (request) =>
      request.body?.["type"] === "sync.poke" &&
      JSON.stringify(request.body["subjects"]).includes(PERSON),
  );
  expect(
    declarationsOf((await callUser<Json>("/choices", session)).body)["newsletter"].choice,
  ).toBe("withdrawn");

  // Switching it on again right away works: the latest record decides.
  const again = await callUser<Json>("/consents", session, {
    body: { declarations: ["newsletter"], proof: PROOF },
  });
  expect(again.body["state"].grants["newsletter"].state).toBe("granted");

  for (const body of [{ declarations: ["account"] }, { declarations: ["ghost"] }, {}]) {
    expect((await callUser("/withdrawals", session, { body })).status).toBeGreaterThanOrEqual(400);
  }
});

test("a declaration Global Privacy Control refuses can still be switched on in the portal", async () => {
  await inForce(APP);
  const session = await userSession(U1);
  const headers = { "sec-gpc": "1" };
  const before = await callUser<Json>("/choices", session, { headers, cf: CALIFORNIA });
  expect(before.body).toMatchObject({
    gpc: true,
    jurisdiction: { country: "US", region: "US-CA" },
  });
  expect(before.body["jurisdiction"].gpc).toContain("measurement");
  const declarations = declarationsOf(before.body);
  // The signal refuses measurement in California; the newsletter is not touched.
  expect(declarations["analytics"]).toMatchObject({ gpcRefused: true, canChoose: true });
  expect(declarations["newsletter"].gpcRefused).toBeUndefined();

  const granted = await callUser<Json>("/consents", session, {
    headers,
    cf: CALIFORNIA,
    body: { declarations: ["analytics"], proof: PROOF },
  });
  expect(granted.status).toBe(201);
  // The record keeps that the signal was set, and where; the grant stands against the signal.
  const [event] = await (await testStore()).subjectEvents(APP, PERSON);
  expect(event).toMatchObject({ context: { gpc: true, region: "US-CA" } });
  expect(granted.body["state"].grants["analytics"]).toMatchObject({ state: "granted", gpc: true });
  const after = await callUser<Json>("/choices", session, { headers, cf: CALIFORNIA });
  expect(declarationsOf(after.body)["analytics"]).toMatchObject({ choice: "granted" });
  expect(declarationsOf(after.body)["analytics"].gpcRefused).toBeUndefined();
  // In Germany the signal refuses nothing.
  const germany = await callUser<Json>("/choices", session, { headers, cf: { country: "DE" } });
  expect(germany.body["jurisdiction"].gpc).toEqual([]);
});

test("the site's regional rules and a declaration's jurisdiction decide what is offered", async () => {
  const limited = privacyMd(APP).replace(
    "category: measurement",
    "category: measurement\njurisdiction: US-CA",
  );
  await inForce(APP, limited);
  const session = await userSession(U1);
  const inGermany = await callUser<Json>("/choices", session, { cf: { country: "DE" } });
  expect(declarationsOf(inGermany.body)["analytics"]).toBeUndefined();
  const refused = await callUser<Json>("/consents", session, {
    cf: { country: "DE" },
    body: { declarations: ["analytics"], proof: PROOF },
  });
  expect(refused.status).toBe(422);
  expect(refused.body["code"]).toBe("not_in_jurisdiction");
  const inCalifornia = await callUser<Json>("/choices", session, { cf: CALIFORNIA });
  expect(declarationsOf(inCalifornia.body)["analytics"]).toMatchObject({ canChoose: true });
  // An unknown location is treated as the strictest place and gets the fallback rule.
  const nowhere = await callUser<Json>("/choices", session);
  expect(nowhere.body["jurisdiction"]).toMatchObject({ country: null, region: null });
  expect(nowhere.body["jurisdiction"].rule).not.toBeNull();
});

test("versions that are or were in force are listed and can be read as they were served", async () => {
  await inForce(APP);
  await consent(APP, (await (await testStore()).getPolicy(APP, 1))!.version, { subject: PERSON });
  await observe(APP, privacyMd(APP, { newsletter: "A second text." }));
  await approve(APP, 2);
  await observe(APP, privacyMd(APP, { newsletter: "A third text, still pending." }));
  const session = await userSession(U1);
  const listed = await callUser<Json>("/versions", session);
  expect(listed.body["answered"]).toMatchObject({ version: 1 });
  // A version that is not approved is none of the user's business.
  expect(
    listed.body["versions"].map((version: Json) => [version["number"], version["state"]]),
  ).toEqual([
    [2, "in_force"],
    [1, "superseded"],
  ]);
  const first = await callUser<Json>("/versions/1", session);
  expect(first.status).toBe(200);
  expect(first.body["markdown"]).toContain("We send you our newsletter.");
  // Variables are filled with the values the version was approved with.
  expect(first.body["markdown"]).toContain("Questions go to Example Ltd.");
  expect(first.body["markdown"]).not.toContain("{{");
  expect(first.body["markdown"]).not.toContain("consentedge:declaration");
  expect((await callUser<Json>("/versions/2", session)).body["markdown"]).toContain(
    "A second text.",
  );
  expect((await callUser("/versions/3", session)).status).toBe(404);
  expect((await callUser("/versions/9", session)).status).toBe(404);
});

test("who may consent: the person themselves, a representative for the organisation, nobody else", async () => {
  await inForce(APP, privacyMd(APP, { withOrganisation: true }));
  const body = { declarations: ["newsletter"], proof: PROOF };
  const attempt = async (identity: Identity, payload: Record<string, unknown> = body) => {
    const response = await callUser<Json>("/consents", await userSession(identity), {
      body: payload,
    });
    return [response.status, response.body["code"]];
  };
  // Without the authority, for another person, for a device.
  expect(await attempt({ ...U1, authority: ["data.request"] })).toEqual([403, "missing_authority"]);
  expect(await attempt({ ...U1, subject: `person:${APP}/u2` })).toEqual([
    403,
    "not_the_data_subject",
  ]);
  expect(await attempt({ ...U1, subject: "device:d1" })).toEqual([403, "device_subject"]);
  // A representative consents for the organisation, to the organisation's declarations only.
  const org = `org:${APP}/acme`;
  expect(await attempt({ ...U1, subject: org })).toEqual([422, "wrong_party_kind"]);
  expect(
    await attempt({ ...U1, subject: org }, { declarations: ["team-reports"], proof: PROOF }),
  ).toEqual([201, undefined]);
  expect(await attempt(U1, { declarations: ["team-reports"], proof: PROOF })).toEqual([
    422,
    "wrong_party_kind",
  ]);
  // A member who is no representative reads the organisation's choices and changes nothing.
  const member = await userSession({
    ...U1,
    user: "u9",
    subject: org,
    authority: ["data.request"],
  });
  const view = await callUser<Json>("/choices", member);
  expect(view.body).toMatchObject({ subject: org, mayConsent: false });
  expect(declarationsOf(view.body)["team-reports"]).toMatchObject({
    choice: "granted",
    canChoose: true,
  });
  expect(declarationsOf(view.body)["newsletter"].canChoose).toBe(false);
  expect(
    (await callUser("/withdrawals", member, { body: { declarations: ["team-reports"] } })).status,
  ).toBe(403);
});

test("a session belongs to one party of one app, and an identity token opens one session", async () => {
  await registerApp("app-b");
  await inForce(APP);
  const token = await identityToken(U1);
  const opened = await call("/user/api/session", { method: "POST", token, protocol: null });
  expect(opened.status).toBe(201);
  const replay = await call("/user/api/session", { method: "POST", token, protocol: null });
  expect(replay.status).toBe(401);
  expect(((await replay.json()) as Json)["code"]).toBe("replayed");
  expect((await call("/user/api/choices", { protocol: null })).status).toBe(401);
  // An app token is not a session.
  const { appToken } = await import("./support/harness.ts");
  expect(
    (await call("/user/api/choices", { token: await appToken(APP), protocol: null })).status,
  ).toBe(401);
  // Another app's user sees that app's policy, not this one's.
  const other = await userSession({ app: "app-b", user: "u1" });
  expect((await callUser<Json>("/choices", other)).body).toMatchObject({
    app: "app-b",
    policy: null,
  });
  expect((await callUser("/versions/1", other)).status).toBe(404);
});

test("one signed-in user cannot fill the log", async () => {
  await inForce(APP);
  const session = await userSession(U1);
  const store = await testStore();
  const window = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  for (let i = 0; i < USER_WRITES_PER_HOUR - 1; i++) {
    await store.spendWriteBudget(
      `${APP}:${PERSON}:${window}`,
      USER_WRITES_PER_HOUR,
      new Date(window + 3_600_000).toISOString(),
    );
  }
  const body = { declarations: ["newsletter"] };
  expect((await callUser("/withdrawals", session, { body })).status).toBe(201);
  const refused = await callUser("/withdrawals", session, { body });
  expect(refused.status).toBe(429);
  expect(Number(refused.response.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await store.subjectEvents(APP, PERSON)).toHaveLength(1);
});

test("a withdrawal in the portal takes effect against a consent dated ahead of core's clock", async () => {
  const version = await inForce(APP);
  // The middleware's clock runs two minutes ahead; core accepts its record within the skew window.
  await consent(APP, version, {
    subject: PERSON,
    granted: ["newsletter"],
    occurredAt: at(120_000),
  });
  const session = await userSession(U1);
  const withdrawn = await callUser<Json>("/withdrawals", session, {
    body: { declarations: ["newsletter"] },
  });
  expect(withdrawn.status).toBe(201);
  expect(withdrawn.body["state"].grants["newsletter"].state).toBe("withdrawn");
  expect((await stateOf(APP, PERSON)).grants["newsletter"]?.state).toBe("withdrawn");
});

test("the portal shows where a declaration is active: its zones", async () => {
  await inForce(APP, privacyMd(APP, { analyticsLines: ["zones: /shop/*, /portal/*"] }));
  const session = await userSession(U1);
  const declarations = declarationsOf((await callUser<Json>("/choices", session)).body);
  expect(declarations["analytics"].zones).toEqual(["/portal/*", "/shop/*"]);
  expect(declarations["newsletter"].zones).toEqual([]);
  // The portal asks for the site as a whole: a declaration with zones can be granted here.
  const granted = await callUser<Json>("/consents", session, {
    body: { declarations: ["analytics"], proof: PROOF },
  });
  expect(granted.status).toBe(201);
  expect(granted.body["state"].grants["analytics"].state).toBe("granted");
  // The version as it was served lists the zones too.
  const served = await callUser<Json>("/versions/1", session);
  const view = (served.body["view"].categories as Json[])
    .flatMap((category) => category["declarations"] as Json[])
    .find((declaration) => declaration["id"] === "analytics");
  expect(view?.["zones"]).toEqual(["/portal/*", "/shop/*"]);
});
