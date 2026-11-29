import {
  decodeJws,
  generateEd25519KeyPair,
  exportPrivateJwk,
  TOKEN_TYPES,
  verifyIdentityToken,
} from "@consentedge/schema";
import { expect, test } from "vitest";
import { ConfigurationError, createConsentedge } from "../src/index.ts";
import { ACME, ALICE, APP, APP_BASE, CORE_ORIGIN, harness } from "./support/fixtures.ts";

test("the identity token carries the protocol's claims and verifies against the app's key set", async () => {
  const h = await harness();
  const token = await h.ce.mintDashboardToken({
    actor: ALICE,
    subject: ACME,
    authority: ["consent.manage", "data.request"],
    org: ACME,
  });
  expect(decodeJws(token).header).toMatchObject({ alg: "EdDSA", typ: TOKEN_TYPES.identity });

  // Core verifies it against the key set the app publishes.
  const response = await h.ce.handler({ basePath: "/consentedge" })(
    new Request(`${APP_BASE}/.well-known/jwks.json`),
  );
  expect(response.status).toBe(200);
  const jwks = (await response.json()) as Awaited<ReturnType<typeof h.ce.jwks>>;
  expect(jwks).toEqual(await h.ce.jwks());
  expect(jwks.keys).toHaveLength(1);
  // The published key has no private part.
  expect(jwks.keys[0]).toEqual({
    kty: "OKP",
    crv: "Ed25519",
    x: h.signingKey.x,
    kid: h.signingKey.kid,
    alg: "EdDSA",
    use: "sig",
  });

  const claims = await verifyIdentityToken(token, jwks, {
    now: h.clock.now(),
    audience: CORE_ORIGIN,
    issuer: APP,
  });
  const now = Math.floor(h.clock.now() / 1000);
  expect(claims).toEqual({
    iss: APP,
    aud: CORE_ORIGIN,
    sub: ALICE,
    sbj: ACME,
    auth: ["consent.manage", "data.request"],
    org: ACME,
    iat: now,
    exp: now + 300,
    jti: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });

  // Each token has its own ID; the subject defaults to the actor.
  const other = await h.ce.mintDashboardToken({
    actor: ALICE,
    authority: ["privacy.manage"],
    ttlSec: 60,
  });
  const otherClaims = await verifyIdentityToken(other, jwks, {
    now: h.clock.now(),
  });
  expect(otherClaims).toMatchObject({ sub: ALICE, sbj: ALICE, exp: now + 60 });
  expect(otherClaims.jti).not.toBe(claims.jti);
});

test("a token cannot live longer than five minutes or name another app's subjects", async () => {
  const { ce } = await harness();
  await expect(
    ce.mintDashboardToken({ actor: ALICE, authority: ["consent.manage"], ttlSec: 301 }),
  ).rejects.toBeInstanceOf(ConfigurationError);
  await expect(
    ce.mintDashboardToken({ actor: ALICE, authority: ["consent.manage"], ttlSec: 0 }),
  ).rejects.toBeInstanceOf(ConfigurationError);
  await expect(
    ce.mintDashboardToken({ actor: "person:other/alice", authority: ["consent.manage"] }),
  ).rejects.toThrow(/belong to the issuing app/);
});

test("the dashboard URL carries the token in the fragment", async () => {
  const h = await harness({ dashboardUrl: "https://privacy.example/me?lang=de" });
  const url = new URL(await h.ce.dashboardUrl({ actor: ALICE, authority: ["consent.manage"] }));
  expect(url.origin + url.pathname + url.search).toBe("https://privacy.example/me?lang=de");
  expect(url.hash.startsWith("#token=")).toBe(true);
  const claims = await verifyIdentityToken(url.hash.slice("#token=".length), await h.ce.jwks(), {
    now: h.clock.now(),
  });
  expect(claims.sub).toBe(ALICE);

  // By default the dashboard is at core.
  const byDefault = await harness();
  const defaultUrl = await byDefault.ce.dashboardUrl({
    actor: ALICE,
    authority: ["consent.manage"],
  });
  expect(defaultUrl.startsWith(`${CORE_ORIGIN}/user/#token=`)).toBe(true);
});

test("the signing key may be given as a JSON string, and bad options are refused", async () => {
  const h = await harness();
  const asString = h.another({ signingKey: JSON.stringify(h.signingKey) });
  expect(await asString.jwks()).toEqual(await h.ce.jwks());

  const pair = await generateEd25519KeyPair();
  const { d: _d, ...publicOnly } = await exportPrivateJwk(pair.privateKey);
  await expect(h.another({ signingKey: publicOnly }).jwks()).rejects.toBeInstanceOf(
    ConfigurationError,
  );
  await expect(h.another({ signingKey: "not json" }).jwks()).rejects.toBeInstanceOf(
    ConfigurationError,
  );
  for (const bad of [
    { app: "Not A Slug" },
    { app: "other" },
    { coreUrl: "core.test" },
    { coreUrl: "ftp://core.test" },
    { tablePrefix: "bad prefix; DROP" },
  ]) {
    expect(() => createConsentedge({ ...h.options, ...bad })).toThrow(ConfigurationError);
  }
});
