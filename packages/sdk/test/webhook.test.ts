import {
  generateEd25519KeyPair,
  hashManifest,
  toTimestamp,
  type Webhook,
} from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  ALICE,
  APP_BASE,
  BOB,
  generate,
  harness,
  NEWSLETTER,
  POLICY,
  type Harness,
} from "./support/fixtures.ts";

const URL = `${APP_BASE}/webhooks`;

function poke(h: Harness, id = "wh_1"): Webhook {
  return { v: 0, id, sentAt: toTimestamp(h.clock.now()), type: "sync.poke", subjects: [ALICE] };
}

async function coreHoldsGrant(h: Harness): Promise<void> {
  await h.core.record({
    v: 0,
    type: "granted",
    subject: ALICE,
    actor: ALICE,
    authority: ["consent.manage"],
    purpose: NEWSLETTER,
    revision: 1,
    occurredAt: toTimestamp(h.clock.now()),
    origin: "core",
  });
}

test("a correctly signed webhook is handled", async () => {
  const h = await harness();
  await h.ce.sync();
  await coreHoldsGrant(h);
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const response = await handle(await h.core.signedRequest("POST", URL, poke(h)));
  expect(response.status).toBe(204);
  expect(response.headers.get("Consentedge-Protocol")).toBe("0");
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
});

test("webhooks that are not acceptably signed are rejected and have no effect", async () => {
  const h = await harness();
  await h.ce.sync();
  await coreHoldsGrant(h);
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const stranger = await generateEd25519KeyPair();

  const forged: [string, Request][] = [
    ["no signature", await h.core.signedRequest("POST", URL, poke(h), { omitSignature: true })],
    [
      "signed with another key",
      await h.core.signedRequest("POST", URL, poke(h), { privateKey: stranger.privateKey }),
    ],
    [
      "signed for another app",
      await h.core.signedRequest("POST", URL, poke(h), { audience: "other" }),
    ],
    [
      "signed by another issuer",
      await h.core.signedRequest("POST", URL, poke(h), { issuer: "https://evil.test" }),
    ],
    [
      "body changed after signing",
      await h.core.signedRequest("POST", URL, poke(h), {
        sentBody: JSON.stringify({ ...poke(h), subjects: [ALICE, BOB] }),
      }),
    ],
    [
      "signed for another URL",
      new Request(URL, await h.core.signedRequest("POST", `${APP_BASE}/export`, poke(h))),
    ],
  ];
  for (const [name, request] of forged) {
    const response = await handle(request);
    expect(response.status, name).toBe(401);
    expect(response.headers.get("content-type"), name).toBe("application/problem+json");
    expect(await response.json(), name).toMatchObject({
      type: "urn:consentedge:problem:unauthorized",
    });
  }
  // None of them made the app sync.
  expect(await h.ce.events(ALICE)).toEqual([]);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);

  // An expired signature is rejected too.
  const old = await h.core.signedRequest("POST", URL, poke(h));
  h.clock.advance(10 * 60 * 1000);
  expect((await handle(old)).status).toBe(401);

  // A request without the protocol header is refused before anything else.
  const unversioned = await h.core.signedRequest("POST", URL, poke(h), { omitProtocol: true });
  expect(await (await handle(unversioned)).json()).toMatchObject({
    type: "urn:consentedge:problem:unsupported_protocol_version",
    status: 400,
  });
});

test("a signature is accepted once", async () => {
  const h = await harness();
  await h.ce.sync();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const first = await h.core.signedRequest("POST", URL, poke(h), { jti: "same" });
  const replay = await h.core.signedRequest("POST", URL, poke(h), { jti: "same" });
  expect((await handle(first)).status).toBe(204);
  expect((await handle(replay)).status).toBe(401);
});

test("a webhook ID handled before is acknowledged and ignored", async () => {
  const h = await harness();
  await h.ce.sync();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "wh_7")))).status).toBe(204);
  await coreHoldsGrant(h);
  // Core retries the delivery: nothing happens.
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "wh_7")))).status).toBe(204);
  expect(await h.ce.events(ALICE)).toEqual([]);
  // A new delivery does sync.
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "wh_8")))).status).toBe(204);
  expect(await h.ce.events(ALICE)).toHaveLength(1);
});

test("core's key set is cached, and fetched again after a rotation", async () => {
  const h = await harness();
  await h.ce.sync();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const jwksCalls = (): number =>
    h.core.calls.filter((call) => call === "GET /.well-known/jwks.json").length;
  const before = jwksCalls();

  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "a")))).status).toBe(204);
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "b")))).status).toBe(204);
  expect(jwksCalls()).toBe(before);

  // A second isolate reads the key set from D1, not from core.
  const second = h.another().handler({ basePath: "/consentedge" });
  expect((await second(await h.core.signedRequest("POST", URL, poke(h, "c")))).status).toBe(204);
  expect(jwksCalls()).toBe(before);

  // Core rotates its key. Within a minute of the last fetch the old set is trusted as is …
  await h.core.rotateKey();
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "d")))).status).toBe(401);
  expect(jwksCalls()).toBe(before);
  // … afterwards an unknown key makes the app fetch the set once more.
  h.clock.advance(61_000);
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h, "e")))).status).toBe(204);
  expect(jwksCalls()).toBe(before + 1);
});

test("a webhook is verified without an earlier sync by fetching core's keys", async () => {
  const h = await harness();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  expect((await handle(await h.core.signedRequest("POST", URL, poke(h)))).status).toBe(204);
});

test("with a deferrer, a poke is acknowledged first and synced afterwards", async () => {
  const h = await harness();
  await h.ce.sync();
  await coreHoldsGrant(h);
  const deferred: Promise<unknown>[] = [];
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const response = await handle(await h.core.signedRequest("POST", URL, poke(h)), {
    waitUntil: (promise) => void deferred.push(promise),
  });
  expect(response.status).toBe(202);
  expect(deferred).toHaveLength(1);
  await Promise.all(deferred);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
});

test("policy.published refreshes the manifest; a breaking change invalidates grants", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  // A breaking change to the newsletter purpose is approved and published at core.
  const next = (await generate({ [NEWSLETTER]: 2 })).manifest;
  const manifest = await h.core.publish(next);
  const webhook: Webhook = {
    v: 0,
    id: "wh_policy",
    sentAt: toTimestamp(h.clock.now()),
    type: "policy.published",
    policy: POLICY,
    document: "privacy_notice",
    locale: "de",
    region: "EU",
    revision: 2,
    manifest,
    effectiveAt: toTimestamp(h.clock.now()),
    tier: "breaking",
    noticeFrom: toTimestamp(h.clock.now()),
  };
  const handle = h.ce.handler({ basePath: "/consentedge" });
  expect((await handle(await h.core.signedRequest("POST", URL, webhook))).status).toBe(204);

  expect((await h.ce.status()).manifest).toBe(await hashManifest(next));
  // The grant was for revision 1: it no longer counts …
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({
    entitled: false,
    reason: "consent_outdated",
  });
  // … and the subject is asked again, with the section compiled into the app.
  const prompts = await h.ce.pendingPrompts(ALICE);
  expect(prompts).toContainEqual({
    kind: "consent",
    cause: "revised",
    for: ALICE,
    purpose: NEWSLETTER,
    revision: 2,
    section: {
      hash: next.purposes[0]?.section?.hash,
      path: "sections/newsletter.md",
      text: "We send you our newsletter.",
    },
  });
  expect(prompts).toContainEqual({
    kind: "notice",
    cause: "first",
    for: ALICE,
    document: "privacy_notice",
    policy: POLICY,
    tier: "breaking",
  });

  // Granting again is for the new revision.
  h.clock.advance(1000);
  const again = await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(again).toMatchObject({ revision: 2 });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
});

test("request.created records the request and tells the app", async () => {
  const told: unknown[] = [];
  const h = await harness({ onRequestCreated: (request) => void told.push(request) });
  await h.ce.sync();
  const deadline = toTimestamp(h.clock.now() + 30 * 24 * 60 * 60 * 1000);
  const webhook: Webhook = {
    v: 0,
    id: "wh_req",
    sentAt: toTimestamp(h.clock.now()),
    type: "request.created",
    request: "req_1",
    kind: "erasure",
    subject: ALICE,
    purpose: NEWSLETTER,
    deadline,
  };
  const handle = h.ce.handler({ basePath: "/consentedge" });
  expect((await handle(await h.core.signedRequest("POST", URL, webhook))).status).toBe(204);
  expect(told).toEqual([
    { id: "req_1", kind: "erasure", subject: ALICE, purpose: NEWSLETTER, deadline },
  ]);
  const status = await handle(await h.core.signedRequest("GET", `${APP_BASE}/requests/req_1`));
  expect(await status.json()).toEqual({ id: "req_1", kind: "erasure", status: "pending" });
});

test("a body that is not a webhook is refused", async () => {
  const h = await harness();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const response = await handle(await h.core.signedRequest("POST", URL, { type: "unknown" }));
  expect(response.status).toBe(400);
});
