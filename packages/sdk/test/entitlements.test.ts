import { toTimestamp, validateManifest, type Webhook } from "@consentedge/schema";
import { Hono } from "hono";
import { expect, test } from "vitest";
import { ConfigurationError, NotEntitledError } from "../src/index.ts";
import {
  ACCOUNT,
  ACME,
  ALICE,
  ANALYTICS,
  APP_BASE,
  BILLING,
  BOB,
  generate,
  harness,
  NEWSLETTER,
  ORG_DATA,
  POLICY,
  SUMMARIES,
  type Harness,
} from "./support/fixtures.ts";

/** Lets core announce a published document version, as it does after an approval. */
async function publishDocument(h: Harness, document: string, revision: number): Promise<void> {
  const webhook: Webhook = {
    v: 0,
    id: `wh_${document}_${revision}`,
    sentAt: toTimestamp(h.clock.now()),
    type: "policy.published",
    policy: POLICY,
    document,
    locale: "en",
    region: "EU",
    revision,
    manifest: h.core.published?.hash ?? POLICY,
    effectiveAt: toTimestamp(h.clock.now() + revision),
    tier: "breaking",
    noticeFrom: toTimestamp(h.clock.now() + revision),
  };
  const request = await h.core.signedRequest("POST", `${APP_BASE}/webhooks`, webhook);
  expect((await h.ce.handler({ basePath: "/consentedge" })(request)).status).toBe(204);
}

test("the fixture manifest is a valid manifest", async () => {
  expect(validateManifest((await generate()).manifest)).toMatchObject({ ok: true });
});

test("each instrument's condition is evaluated from local state", async () => {
  const h = await harness();
  await h.ce.sync();

  expect(await h.ce.decisions(ALICE)).toEqual([
    { purpose: NEWSLETTER, entitled: false, reason: "consent_missing", party: "subject" },
    { purpose: SUMMARIES, entitled: false, reason: "consent_missing", party: "subject" },
    { purpose: ACCOUNT, entitled: false, reason: "terms_not_accepted", party: "subject" },
    { purpose: ANALYTICS, entitled: true, reason: "ok" },
    { purpose: BILLING, entitled: true, reason: "ok" },
    { purpose: ORG_DATA, entitled: false, reason: "organisation_required" },
  ]);

  // Contract: the terms have to be accepted at their current revision.
  await publishDocument(h, "terms", 1);
  await h.ce.accept({ subject: ALICE, document: "terms" });
  expect(await h.ce.entitled(ALICE, ACCOUNT)).toBe(true);
  await publishDocument(h, "terms", 2);
  expect(await h.ce.decide(ALICE, ACCOUNT)).toMatchObject({
    entitled: false,
    reason: "terms_outdated",
  });
  h.clock.advance(1000);
  expect(await h.ce.accept({ subject: ALICE, document: "terms" })).toMatchObject({
    revision: 2,
    policy: POLICY,
    actor: ALICE,
    authority: ["terms.accept"],
  });
  expect(await h.ce.entitled(ALICE, ACCOUNT)).toBe(true);
});

test("a purpose that is not in the published manifest is off", async () => {
  // The app is built with a purpose core has not published yet.
  const built = await generate();
  const h = await harness({ publish: false });
  await h.core.publish({
    ...built.manifest,
    purposes: built.manifest.purposes.filter((purpose) => purpose.id !== BILLING),
    features: [],
  });
  await h.ce.sync();
  expect(await h.ce.decide(ALICE, BILLING)).toEqual({
    purpose: BILLING,
    entitled: false,
    reason: "purpose_unknown",
  });
  expect(await h.ce.decide(ALICE, "example/never-declared")).toMatchObject({
    reason: "purpose_unknown",
  });
  expect(await h.ce.decideFeature(ALICE, "digest")).toEqual({
    feature: "digest",
    entitled: false,
    known: false,
    purposes: [],
  });
  expect((await h.ce.status()).manifestIsCompiled).toBe(false);
});

test("a purpose the deployment has switched off is off", async () => {
  const h = await harness({ disabledPurposes: [BILLING] });
  await h.ce.sync();
  expect(await h.ce.decide(ALICE, BILLING)).toMatchObject({
    entitled: false,
    reason: "purpose_disabled",
  });
});

test("a person within an organisation needs both parties' conditions", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: SUMMARIES });
  expect(await h.ce.entitled(ALICE, SUMMARIES)).toBe(true);
  expect(await h.ce.decide(ALICE, SUMMARIES, { org: ACME })).toEqual({
    purpose: SUMMARIES,
    entitled: false,
    reason: "consent_missing",
    party: "organisation",
  });

  // An organisation's event names the actor and the authority the app asserts.
  const granted = await h.ce.grant({
    subject: ACME,
    purpose: SUMMARIES,
    actor: BOB,
    authority: ["consent.manage", "terms.accept"],
  });
  expect(granted).toMatchObject({
    subject: ACME,
    actor: BOB,
    authority: ["consent.manage", "terms.accept"],
    origin: "app",
  });
  expect(await h.ce.entitled(ALICE, SUMMARIES, { org: ACME })).toBe(true);
  // The organisation's grant does not replace the person's consent.
  expect(await h.ce.decide(BOB, SUMMARIES, { org: ACME })).toMatchObject({
    entitled: false,
    party: "subject",
  });

  // Confidentiality terms are the organisation's to accept.
  await publishDocument(h, "data_use", 1);
  expect(await h.ce.decide(ALICE, ORG_DATA, { org: ACME })).toMatchObject({
    entitled: false,
    reason: "organisation_not_accepted",
    party: "organisation",
  });
  await h.ce.accept({ subject: ACME, document: "data_use", actor: BOB });
  expect(await h.ce.entitled(ALICE, ORG_DATA, { org: ACME })).toBe(true);
  expect(await h.ce.entitled(ACME, ORG_DATA)).toBe(true);
  expect(await h.ce.decide(ALICE, ORG_DATA)).toMatchObject({ reason: "organisation_required" });

  await expect(h.ce.entitled(ALICE, SUMMARIES, { org: BOB })).rejects.toBeInstanceOf(
    ConfigurationError,
  );
  await expect(h.ce.entitled("not a subject", SUMMARIES)).rejects.toBeInstanceOf(
    ConfigurationError,
  );
});

test("a feature is entitled when all of its purposes are", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.featureEntitled(ALICE, "digest")).toBe(false);
  await h.ce.grant({ subject: ALICE, purpose: SUMMARIES });
  expect(await h.ce.decideFeature(ALICE, "digest")).toEqual({
    feature: "digest",
    entitled: true,
    known: true,
    purposes: [
      { purpose: NEWSLETTER, entitled: true, reason: "ok" },
      { purpose: SUMMARIES, entitled: true, reason: "ok" },
    ],
  });
  expect(await h.ce.featureEntitled(ALICE, "unknown-feature")).toBe(false);
});

test("the plain guard returns a 403 problem, or null", async () => {
  const h = await harness();
  await h.ce.sync();
  const refusal = await h.ce.guard(ALICE, { purpose: NEWSLETTER });
  expect(refusal?.status).toBe(403);
  expect(refusal?.headers.get("content-type")).toBe("application/problem+json");
  expect(await refusal?.json()).toEqual({
    type: "urn:consentedge:problem:forbidden",
    title: "Not permitted",
    status: 403,
    purpose: NEWSLETTER,
    reason: "consent_missing",
  });
  await expect(h.ce.require(ALICE, { feature: "digest" })).rejects.toBeInstanceOf(NotEntitledError);
  await expect(h.ce.require(ALICE, { feature: "nope" })).rejects.toMatchObject({
    purpose: "nope",
    reason: "purpose_unknown",
  });

  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.guard(ALICE, { purpose: NEWSLETTER })).toBeNull();
  await expect(h.ce.require(ALICE, { purpose: NEWSLETTER })).resolves.toBeUndefined();
  // By route: the purposes whose declared routes cover the path.
  expect(await h.ce.guard(ALICE, { route: "/api/newsletter/subscribe" })).toBeNull();
  expect((await h.ce.guard(ALICE, { route: "/api/summaries/42" }))?.status).toBe(403);
  expect(await h.ce.check(ALICE, { route: "/undeclared" })).toEqual({
    entitled: true,
    decisions: [],
  });
});

test("a declared route is refused while nothing is known to be published", async () => {
  // Before the first sync the app knows no published manifest. The build still knows which
  // purposes its routes serve, so the route guard refuses instead of waving the request through.
  const h = await harness();
  expect(await h.ce.check(ALICE, { route: "/api/newsletter/subscribe" })).toMatchObject({
    entitled: false,
    refused: { purpose: NEWSLETTER, reason: "purpose_unknown" },
  });
  expect(await h.ce.check(ALICE, { route: "/undeclared" })).toEqual({
    entitled: true,
    decisions: [],
  });
});

test("the Hono middleware guards routes from local state", async () => {
  const h = await harness();
  await h.ce.sync();
  const app = new Hono();
  const subject = (c: { req: { header(name: string): string | undefined } }): string | undefined =>
    c.req.header("x-user");
  // By the manifest's routes …
  app.use("/api/*", h.ce.middleware({ subject }));
  app.get("/api/newsletter/issues", (c) => c.text("issues"));
  app.get("/api/summaries/:id", (c) => c.text("summary"));
  app.get("/api/free", (c) => c.text("free"));
  // … or for a named feature.
  app.get("/digest", h.ce.middleware({ subject, target: { feature: "digest" } }), (c) =>
    c.text("digest"),
  );
  const get = (path: string, user?: string): Response | Promise<Response> =>
    app.request(path, user === undefined ? {} : { headers: { "x-user": user } });

  expect((await get("/api/newsletter/issues")).status).toBe(401);
  expect((await get("/api/newsletter/issues", ALICE)).status).toBe(403);
  expect((await get("/api/free", ALICE)).status).toBe(200);

  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  h.core.reachable = false;
  const allowed = await get("/api/newsletter/issues", ALICE);
  expect(allowed.status).toBe(200);
  expect(await allowed.text()).toBe("issues");
  expect((await get("/api/newsletter/issues", BOB)).status).toBe(403);
  expect((await get("/api/summaries/1", ALICE)).status).toBe(403);
  expect((await get("/digest", ALICE)).status).toBe(403);
  await h.ce.grant({ subject: ALICE, purpose: SUMMARIES });
  expect((await get("/digest", ALICE)).status).toBe(200);
});
