/**
 * Recording consents (protocol §7): the proof of consent and the receipt are verified before
 * anything is stored, the record must fit the policy version it names, and the callers are who
 * they say they are.
 */
import { hashProof, signGateToken } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import {
  at,
  consent,
  consentOf,
  h,
  inForce,
  privacyMd,
  proofOf,
  sendConsent,
  sendEvents,
  setUp,
  stateOf,
  type Json,
} from "./support/fixtures.ts";
import {
  appKey,
  appToken,
  call,
  callAdmin,
  callJson,
  clearRecords,
  gateToken,
  inSeconds,
  kid,
  ORIGIN,
  registerApp,
  testStore,
} from "./support/harness.ts";

const APP = "app-gate";
const OTHER = "app-b";

beforeEach(async () => {
  await clearRecords();
  await registerApp(APP);
  await registerApp(OTHER);
  await setUp();
});

const stored = async () => (await testStore()).searchEvents({ app: APP });

test("a proof that does not verify stores nothing", async () => {
  const version = await inForce(APP);
  const good = proofOf();

  const cases: [string, Parameters<typeof consentOf>[2], string[] | string][] = [
    // The landing point lies outside the button's boundaries.
    [
      "landing",
      {
        proof: { ...good, button: { ...good.button, rect: { x: 0, y: 0, width: 10, height: 10 } } },
      },
      "proof",
    ],
    // The summary is not the summary of the trace.
    ["summary", { proof: { ...good, summary: { ...good.summary, pointerMoves: 9 } } }, "proof"],
    // Proof of read claimed although the page was not scrolled to the end of the policy.
    ["read", { proof: { ...good, policyEnd: 5000 } }, "proof"],
    // "Allow all" pressed, but the record grants only one of two.
    ["button", { proof: proofOf({ button: "allow_all" }), granted: ["newsletter"] }, "proof"],
    // "Only required" pressed, but the record grants something.
    ["button", { proof: proofOf({ button: "only_required" }), granted: ["newsletter"] }, "proof"],
  ];
  for (const [name, options, code] of cases) {
    const response = await sendConsent(APP, await consentOf(APP, version, options));
    expect(response.status, name).toBe(422);
    expect(response.body["type"], name).toBe("urn:consentedge:problem:invalid_proof");
    expect(response.body["code"], name).toBe(code);
    expect(response.body["failures"].length, name).toBeGreaterThan(0);
  }

  // The record names another proof than the one sent.
  const swapped = await consentOf(APP, version);
  const other = await sendConsent(APP, { ...swapped, proof: proofOf({ activation: "keyboard" }) });
  expect(other.status).toBe(422);
  expect(other.body["failures"]).toEqual(["hash_mismatch"]);

  expect((await stored()).entries).toEqual([]);
  expect(await (await testStore()).proofsOf(APP, [swapped.id])).toEqual(new Set());
});

test("a consent with very little interaction is valid", async () => {
  const version = await inForce(APP);
  const proof = proofOf({ activation: "keyboard", button: "allow_all" });
  const response = await sendConsent(
    APP,
    await consentOf(APP, version, { proof, granted: ["newsletter", "analytics"] }),
  );
  expect(response.status).toBe(201);
  expect(response.body["state"].grants).toMatchObject({
    newsletter: { state: "granted" },
    analytics: { state: "granted" },
  });
});

test("the receipt must be the middleware's signature over exactly this record", async () => {
  const version = await inForce(APP);
  const built = await consentOf(APP, version);

  const noReceipt = await sendConsent(APP, { ...built, receipt: "not.a.receipt" });
  expect(noReceipt.status).toBe(422);
  expect(noReceipt.body).toMatchObject({ code: "receipt" });

  // Signed for another record: the choices were changed after signing.
  const changed = { ...built, event: { ...built.event, granted: ["analytics", "newsletter"] } };
  const tampered = await sendConsent(APP, changed);
  expect(tampered.status).toBe(422);
  expect(tampered.body).toMatchObject({ code: "receipt", reason: "request_mismatch" });

  // Signed by another site's middleware, or in another site's name.
  const foreignKey = await sendConsent(APP, await consentOf(APP, version, { signedBy: OTHER }));
  expect(foreignKey.body).toMatchObject({ code: "receipt" });
  const foreignIssuer = await sendConsent(
    APP,
    await consentOf(APP, version, { issuer: "https://elsewhere.example" }),
  );
  expect(foreignIssuer.body).toMatchObject({ code: "receipt", reason: "wrong_issuer" });

  // An app token is not a receipt.
  const wrongType = await sendConsent(APP, { ...built, receipt: await appToken(APP) });
  expect(wrongType.body).toMatchObject({ code: "receipt" });
  expect((await stored()).entries).toEqual([]);
  // No response repeats what was sent.
  expect(JSON.stringify(tampered.body)).not.toContain(built.receipt);
});

test("the record must fit the policy version it names", async () => {
  const version = await inForce(APP);
  const refusedWith = async (options: Parameters<typeof consentOf>[2], code: string) => {
    const response = await sendConsent(APP, await consentOf(APP, version, options));
    expect(response.status, code).toBe(422);
    expect(response.body["type"], code).toBe("urn:consentedge:problem:invalid_event");
    expect(response.body["code"], code).toBe(code);
  };
  // A version core does not have, or another root.
  await refusedWith({ change: (event) => (event.version = 7) }, "unknown_declaration");
  await refusedWith({ change: (event) => (event.policy = h("9")) }, "unknown_declaration");
  // A declaration the version does not have, a required one, another revision, another text.
  await refusedWith({ offered: ["newsletter", "ghost"] }, "unknown_declaration");
  await refusedWith({ offered: ["account"], granted: [] }, "not_optional");
  await refusedWith(
    { change: (event) => (event.offered["newsletter"] = { revision: 2, block: h("1") }) },
    "offer_mismatch",
  );
  await refusedWith(
    {
      change: (event) => {
        const offered = event.offered["newsletter"];
        if (offered) offered.block = h("1");
      },
    },
    "offer_mismatch",
  );
  // An app cannot record consent, and a consent is not dated in the future.
  await refusedWith({ change: (event) => (event.origin = "app") }, "origin_not_allowed");
  await refusedWith({ change: (event) => (event.origin = "core") }, "origin_not_allowed");
  await refusedWith({ occurredAt: at(3_600_000) }, "in_the_future");
  // Consent for a person by somebody else, and without the authority.
  await refusedWith(
    {
      subject: `person:${APP}/1`,
      change: (event) => (event.actor = `person:${APP}/2`),
    },
    "not_the_data_subject",
  );
  await refusedWith(
    {
      subject: `person:${APP}/1`,
      change: (event) => (event.authority = ["data.request"]),
    },
    "missing_authority",
  );
  // Another app's record.
  const foreign = await consentOf(OTHER, version, { signedBy: APP, issuer: `https://${APP}.test` });
  const response = await sendConsent(APP, foreign);
  expect(response.body["code"]).toBe("foreign_app");
  expect((await stored()).entries).toEqual([]);

  // A version that is pending was never served: nobody can have consented to it.
  const { observe } = await import("./support/fixtures.ts");
  const pending = (await observe(APP, privacyMd(APP, { newsletter: "New." }))).body.version;
  const early = await sendConsent(APP, await consentOf(APP, pending));
  expect(early.body["code"]).toBe("unknown_declaration");
});

test("an organisation consents through a representative; a person cannot consent for it", async () => {
  const version = await inForce(APP, privacyMd(APP, { withOrganisation: true }));
  const org = `org:${APP}/acme`;
  const representative = `person:${APP}/rep`;
  const build = (change: Parameters<typeof consentOf>[2]) =>
    consentOf(APP, version, {
      subject: org,
      offered: ["team-reports"],
      granted: ["team-reports"],
      ...change,
    });
  const noActor = await sendConsent(
    APP,
    await build({
      change: (event) => {
        delete event.actor;
        delete event.authority;
      },
    }),
  );
  expect(noActor.body["code"]).toBe("actor_required");
  // The organisation cannot consent to a declaration about a person's data, nor a person to the
  // organisation's.
  const wrongKind = await sendConsent(
    APP,
    await build({
      offered: ["newsletter"],
      granted: [],
      change: (event) => (event.actor = representative),
    }),
  );
  expect(wrongKind.body["code"]).toBe("wrong_party_kind");
  const personForOrg = await sendConsent(
    APP,
    await consentOf(APP, version, {
      subject: representative,
      offered: ["team-reports"],
      granted: ["team-reports"],
    }),
  );
  expect(personForOrg.body["code"]).toBe("wrong_party_kind");

  const ok = await sendConsent(
    APP,
    await build({ change: (event) => (event.actor = representative) }),
  );
  expect(ok.status).toBe(201);
  expect(ok.body["state"].grants["team-reports"].state).toBe("granted");
  // The organisation's state lists its grants; a member has none of their own.
  expect((await stateOf(APP, representative)).grants["team-reports"]?.state).toBe("none");
});

test("authentication failures: no token, the wrong kind, the wrong key, the wrong audience, expired", async () => {
  const version = await inForce(APP);
  const built = await consentOf(APP, version);
  const body = { event: built.event, proof: built.proof, receipt: built.receipt };
  const path = `/v1/apps/${APP}/consents`;
  const failure = async (token: string | undefined, status: number, code: string) => {
    const response = await callJson(path, { body, token });
    expect(response.status, code).toBe(status);
    expect(response.body["code"], code).toBe(code);
    if (status === 401)
      expect(response.response.headers.get("www-authenticate")).toContain("Bearer");
  };
  await failure(undefined, 401, "missing_token");
  await failure("garbage", 401, "malformed");
  // The app's own server may not record a consent: that is the middleware's.
  await failure(await appToken(APP), 403, "wrong_caller");
  // A gate token signed with the app's key, or with another middleware's.
  await failure(
    await signGateToken(
      { iss: APP, aud: ORIGIN, exp: inSeconds(60) },
      { privateKey: await appKey(APP), kid: kid(APP) },
    ),
    401,
    "unknown_key",
  );
  await failure(await gateToken(APP, {}, { signedBy: OTHER }), 401, "unknown_key");
  await failure(await gateToken(APP, { aud: "https://other-core.example" }), 401, "wrong_audience");
  await failure(await gateToken(APP, { exp: inSeconds(-120) }), 401, "expired");
  await failure(await gateToken(APP, { exp: inSeconds(3600) }), 401, "lifetime_too_long");
  await failure(await gateToken("app-unregistered", {}, { signedBy: APP }), 401, "unknown_app");
  // Another app's middleware, with its own valid token.
  await failure(await gateToken(OTHER), 403, "foreign_app");
  expect((await stored()).entries).toEqual([]);

  // An app without a middleware origin has no middleware that could call.
  await registerApp(APP, undefined, { gateOrigin: null });
  await failure(await gateToken(APP), 401, "jwks_unavailable");
  // The protocol header is required on every call.
  expect((await call(path, { gate: APP, body, protocol: null })).status).toBe(400);
});

test("cross-app isolation: state, proofs and records of one app are not another's", async () => {
  const version = await inForce(APP);
  const otherVersion = await inForce(OTHER);
  const visitor = "device:shared-id";
  const id = await consent(APP, version, { subject: visitor });

  // The same device ID at another app is another party: nothing is known of it there.
  expect((await stateOf(OTHER, visitor)).consentVersion).toBe(0);
  await consent(OTHER, otherVersion, { subject: visitor, granted: [] });
  expect((await stateOf(APP, visitor)).grants["newsletter"]?.state).toBe("granted");
  expect((await stateOf(OTHER, visitor)).grants["newsletter"]?.state).toBe("declined");

  // A person of one app cannot be read through another app's token.
  for (const caller of [{ gate: OTHER }, { as: OTHER }] as const) {
    const foreign = await callJson(
      `/v1/apps/${OTHER}/subjects/${encodeURIComponent(`person:${APP}/1`)}/consent`,
      caller,
    );
    expect(foreign.status).toBe(403);
    const direct = await callJson(
      `/v1/apps/${APP}/subjects/${encodeURIComponent(visitor)}/consent`,
      caller,
    );
    expect(direct.status).toBe(403);
  }
  // The proof is stored under its app.
  const store = await testStore();
  expect(await store.getProof(OTHER, id)).toBeNull();
  expect((await callAdmin(`/apps/${OTHER}/consents/${id}`)).status).toBe(404);
  // A version number of another app's policy is not this app's version.
  const borrowed = await consentOf(APP, { ...otherVersion, number: 5 });
  expect((await sendConsent(APP, borrowed)).body["code"]).toBe("unknown_declaration");
});

test("an administrator reads a proof; an erasure of everything removes it", async () => {
  const version = await inForce(APP);
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  const subject = `person:${APP}/77`;
  const built = await consentOf(APP, version, { subject });
  expect((await sendConsent(APP, built)).status).toBe(201);

  const { adminToken, identityToken, callUser } = await import("./support/harness.ts");
  const path = `/v1/apps/${APP}/consents/${built.id}/proof`;
  expect((await call(path, { gate: APP })).status).toBe(401);
  const proof = await callJson<Json>(path, {
    headers: { "cf-access-jwt-assertion": await adminToken() },
  });
  expect(proof.status).toBe(200);
  expect(proof.body).toEqual({ id: built.id, proof: built.proof, receipt: built.receipt });
  expect(await hashProof(proof.body["proof"])).toBe(built.event.proof);

  // The person asks for erasure; the app reports it done; the proof goes with it.
  const opened = await call("/user/api/session", {
    method: "POST",
    token: await identityToken({ app: APP, user: "77" }),
    protocol: null,
  });
  const { token } = (await opened.json()) as { token: string };
  const filed = await callUser<Json>("/requests", token, {
    body: { kind: "erasure" },
  });
  expect(filed.status).toBe(201);
  const request = filed.body["request"].id as string;
  const store = await testStore();
  expect(await store.getProof(APP, built.id)).not.toBeNull();
  const done = await callJson<Json>(`/v1/requests/${request}/status`, {
    as: APP,
    body: { id: `job-${request}`, kind: "erasure", status: "completed" },
  });
  expect(done.status).toBe(200);
  expect(done.body).toMatchObject({ id: request, kind: "erasure", status: "completed" });
  expect(await store.getProof(APP, built.id)).toBeNull();
  expect(
    (await callJson(path, { headers: { "cf-access-jwt-assertion": await adminToken() } })).status,
  ).toBe(404);
  // Another app's server cannot report on the request.
  expect(
    (
      await callJson(`/v1/requests/${request}/status`, {
        as: OTHER,
        body: { id: "x", kind: "erasure", status: "completed" },
      })
    ).status,
  ).toBe(404);
});

test("an erasure of everything ends the grants and removes the merged visitor's proof too", async () => {
  const version = await inForce(APP);
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  const visitor = "device:erase-visitor";
  const person = `person:${APP}/3`;
  const asVisitor = await consentOf(APP, version, {
    subject: visitor,
    granted: ["newsletter", "analytics"],
    occurredAt: at(-9000),
  });
  expect((await sendConsent(APP, asVisitor)).status).toBe(201);
  const merged = await callJson<Json>(`/v1/apps/${APP}/merges`, {
    gate: APP,
    body: { anonymous: visitor, account: person, occurredAt: at(-8000) },
  });
  expect(merged.body["status"]).toBe("merged");
  const asPerson = await consentOf(APP, version, { subject: person, occurredAt: at(-7000) });
  expect((await sendConsent(APP, asPerson)).status).toBe(201);
  expect((await stateOf(APP, person)).grants["newsletter"]?.state).toBe("granted");

  const { identityToken, callUser } = await import("./support/harness.ts");
  const opened = await call("/user/api/session", {
    method: "POST",
    token: await identityToken({ app: APP, user: "3" }),
    protocol: null,
  });
  const { token } = (await opened.json()) as { token: string };
  const filed = await callUser<Json>("/requests", token, { body: { kind: "erasure" } });
  const request = filed.body["request"].id as string;
  const store = await testStore();
  // Requested is not erased.
  expect(await store.getProof(APP, asPerson.id)).not.toBeNull();
  expect((await stateOf(APP, person)).grants["newsletter"]?.state).toBe("granted");
  await callJson(`/v1/requests/${request}/status`, {
    as: APP,
    body: { id: `job-${request}`, kind: "erasure", status: "completed" },
  });

  // The person's proof and the proof of the visitor the merge linked: the same human's trace.
  expect(await store.getProof(APP, asPerson.id)).toBeNull();
  expect(await store.getProof(APP, asVisitor.id)).toBeNull();
  // The grants have ended: the party reads as never asked.
  const after = await stateOf(APP, person);
  expect(after.answered).toBeNull();
  expect(Object.values(after.grants).map((grant) => grant.state)).toEqual(["none", "none"]);

  // The same consent sent again is known, and its proof does not come back.
  const again = await sendConsent(APP, asPerson);
  expect(again.status).toBe(200);
  expect(again.body["status"]).toBe("duplicate");
  expect(await store.getProof(APP, asPerson.id)).toBeNull();
  expect((await stateOf(APP, person)).grants["newsletter"]?.state).toBe("none");
  // A new consent after the erasure counts.
  const fresh = await consentOf(APP, version, { subject: person, occurredAt: at(-10) });
  expect((await sendConsent(APP, fresh)).status).toBe(201);
  expect((await stateOf(APP, person)).grants["newsletter"]?.state).toBe("granted");
});

test("an erasure the app records itself is an erasure all the same", async () => {
  const version = await inForce(APP);
  const person = `person:${APP}/4`;
  const built = await consentOf(APP, version, { subject: person, occurredAt: at(-9000) });
  expect((await sendConsent(APP, built)).status).toBe(201);
  const common = {
    v: 0,
    app: APP,
    subject: person,
    actor: person,
    authority: ["data.request"],
    origin: "app",
    request: "app-req-1",
  };
  const results = await sendEvents(
    [
      { ...common, type: "request_erasure", occurredAt: at(-600), deadline: at(86_400_000) },
      { ...common, type: "request_completed", occurredAt: at(-300) },
    ],
    { as: APP },
  );
  expect(results.map((result) => result.status)).toEqual(["stored", "stored"]);
  const store = await testStore();
  expect(await store.getProof(APP, built.id)).toBeNull();
  expect((await stateOf(APP, person)).grants["newsletter"]?.state).toBe("none");
  // The app tracks its own request: core follows none for it.
  expect(await store.getRequest("app-req-1")).toBeNull();
});

test("a visitor's erasure request on the site is followed and carried out through the app", async () => {
  const version = await inForce(APP);
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  const visitor = "device:erase-me";
  const built = await consentOf(APP, version, { subject: visitor, occurredAt: at(-9000) });
  expect((await sendConsent(APP, built)).status).toBe(201);
  // The middleware records the request for the visitor; the portal has no session for a device.
  const results = await sendEvents(
    [
      {
        v: 0,
        app: APP,
        type: "request_erasure",
        subject: visitor,
        origin: "gate",
        request: "gate-req-1",
        occurredAt: at(-500),
        deadline: at(86_400_000),
      },
    ],
    { gate: APP },
  );
  expect(results[0]?.status).toBe("stored");
  const store = await testStore();
  // Core follows it like a request filed in the portal, and hands it to the app.
  expect(await store.getRequest("gate-req-1")).toMatchObject({
    app: APP,
    subject: visitor,
    kind: "erasure",
    declaration: null,
  });
  const { waitForReceived } = await import("./support/harness.ts");
  const handed = await waitForReceived(APP, (entry) => entry.path === "/erase");
  expect(handed.body).toMatchObject({ request: "gate-req-1", subject: visitor });
  // Sent again, it is the same request.
  await sendEvents(
    [
      {
        v: 0,
        app: APP,
        type: "request_erasure",
        subject: visitor,
        origin: "gate",
        request: "gate-req-1",
        occurredAt: at(-500),
        deadline: at(86_400_000),
      },
    ],
    { gate: APP },
  );
  expect(await store.getProof(APP, built.id)).not.toBeNull();
  // The app reports it done: the visitor's trace is gone.
  const done = await callJson<Json>("/v1/requests/gate-req-1/status", {
    as: APP,
    body: { id: "job-1", kind: "erasure", status: "completed" },
  });
  expect(done.status).toBe(200);
  expect(await store.getProof(APP, built.id)).toBeNull();
  expect((await stateOf(APP, visitor)).grants["newsletter"]?.state).toBe("none");
});
