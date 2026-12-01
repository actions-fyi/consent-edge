import {
  generateEd25519KeyPair,
  importPrivateJwk,
  signVisitorCookie,
  toTimestamp,
  verifyVisitorCookie,
  type ConsentState,
} from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { KeyConfigError, loadKeys } from "../src/keys.ts";
import { call, Jar, setUp, SITE, view } from "./support/harness.ts";

beforeEach(async () => {
  await setUp();
});

/** The lifetime the test cookies are signed with, in seconds. */
const HOUR_SECONDS = 3600;
const now = toTimestamp(Date.now());
const STATE: ConsentState = {
  subject: "device:rotating-visitor",
  policyVersion: 1,
  consentVersion: 1,
  answered: { version: 1, at: now },
  presented: ["heatmaps", "newsletter", "performance-tracking"],
  grants: {
    "performance-tracking": { state: "granted", revision: 2, since: now },
    heatmaps: { state: "declined" },
    newsletter: { state: "declined" },
  },
};

test("the key set lists the current key and the retired ones, public members only", async () => {
  const answer = await call("/.well-known/consentedge/gate-jwks.json");
  expect(answer.headers.get("content-type")).toBe("application/json");
  const { keys } = answer.json<{ keys: Record<string, string>[] }>();
  expect(keys.map((key) => key["kid"])).toEqual(["gate-current", "gate-retired"]);
  for (const key of keys) {
    expect(Object.keys(key).toSorted()).toEqual(["alg", "crv", "kid", "kty", "use", "x"]);
  }
});

test("a cookie signed with a retired key is accepted and signed again with the current one", async () => {
  const retired = JSON.parse((env as unknown as { TEST_RETIRED_KEY: string }).TEST_RETIRED_KEY) as {
    kty: string;
    crv: string;
    x: string;
    d: string;
  };
  const jar = new Jar();
  jar.cookies.set(
    "__Host-consentedge",
    await signVisitorCookie(STATE, {
      privateKey: await importPrivateJwk(retired),
      kid: "gate-retired",
      issuer: SITE,
      maxAge: HOUR_SECONDS,
    }),
  );
  const page = await view("/", { jar });
  // The visitor is known: not asked again.
  expect(page.status).toBe(200);
  const keys = await loadKeys(env);
  const renewed = await verifyVisitorCookie(jar.cookies.get("__Host-consentedge") ?? "", keys.jwks);
  expect(renewed.kid).toBe("gate-current");
  expect(renewed.claims.sub).toBe(STATE.subject);
  expect(renewed.claims.st.grants["performance-tracking"]).toMatchObject({ state: "granted" });
  // A cookie under the current key is left alone.
  const again = await view("/", { jar });
  expect(again.setCookies.filter((cookie) => cookie.startsWith("__Host-consentedge="))).toEqual([]);
});

test("a cookie signed with a key the set does not list is ignored", async () => {
  const stranger = await generateEd25519KeyPair();
  const jar = new Jar();
  jar.cookies.set(
    "__Host-consentedge",
    await signVisitorCookie(STATE, {
      privateKey: stranger.privateKey,
      kid: "gate-current",
      issuer: SITE,
      maxAge: HOUR_SECONDS,
    }),
  );
  expect((await view("/", { jar })).status).toBe(302);
});

test("a cookie of another site is ignored", async () => {
  const keys = await loadKeys(env);
  const jar = new Jar();
  jar.cookies.set(
    "__Host-consentedge",
    await signVisitorCookie(STATE, {
      ...keys.signer,
      issuer: "https://other.test",
      maxAge: HOUR_SECONDS,
    }),
  );
  expect((await view("/", { jar })).status).toBe(302);
});

test("a retired key that is removed from the variable is no longer accepted", async () => {
  const keys = await loadKeys({ SIGNING_KEY: env.SIGNING_KEY, RETIRED_PUBLIC_KEYS: "" });
  expect(keys.jwks.keys.map((key) => key.kid)).toEqual(["gate-current"]);
  // A private key pasted into the variable by mistake is never published.
  const pair = await generateEd25519KeyPair();
  const leaked = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const withLeak = await loadKeys({
    SIGNING_KEY: env.SIGNING_KEY,
    RETIRED_PUBLIC_KEYS: JSON.stringify({ keys: [{ ...leaked, kid: "old" }] }),
  });
  expect(JSON.stringify(withLeak.jwks)).not.toContain(String((leaked as { d: string }).d));
  expect(withLeak.jwks.keys.map((key) => key.kid)).toEqual(["gate-current", "old"]);
});

test("unusable keys are a configuration error that names no value", async () => {
  await expect(
    loadKeys({ SIGNING_KEY: "secret-nonsense", RETIRED_PUBLIC_KEYS: "" }),
  ).rejects.toThrow(KeyConfigError);
  await expect(
    loadKeys({ SIGNING_KEY: env.SIGNING_KEY, RETIRED_PUBLIC_KEYS: "{secret" }),
  ).rejects.toThrow("RETIRED_PUBLIC_KEYS is not a JWKS document");
  const answer = await view("/", { vars: { SIGNING_KEY: "secret-nonsense" } });
  expect(answer.status).toBe(500);
  expect(answer.text).not.toContain("secret-nonsense");
});
