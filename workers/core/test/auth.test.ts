import {
  generateEd25519KeyPair,
  exportPublicJwk,
  isProblem,
  JWKS_PATH,
  problemCode,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  signAppToken,
  TOKEN_TYPES,
  verifyWithJwks,
} from "@consentedge/schema";
import type { Jwks, Problem } from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { SESSION_TOKEN_TYPE } from "../src/auth/user.ts";
import {
  appToken,
  call,
  callJson,
  clearRecords,
  inSeconds,
  ORIGIN,
  registerApp,
  testStore,
  userSession,
} from "./support/harness.ts";

beforeAll(async () => {
  await clearRecords();
  await registerApp("app-a");
  await registerApp("app-b");
});

/** Checks that the response is a 401 problem document and returns its `code`. */
async function refusal(response: Response): Promise<unknown> {
  expect(response.status).toBe(401);
  expect(response.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
  expect(response.headers.get("www-authenticate")).toContain("Bearer");
  expect(response.headers.get(PROTOCOL_HEADER)).toBe("0");
  const body = (await response.json()) as Problem;
  expect(isProblem(body)).toBe(true);
  expect(problemCode(body)).toBe("unauthorized");
  return body["code"];
}

test("a valid app token is accepted", async () => {
  const response = await call("/v1/sync/root", { as: "app-a" });
  expect(response.status).toBe(200);
  expect(response.headers.get(PROTOCOL_HEADER)).toBe("0");
});

test("a request without a token is refused", async () => {
  expect(await refusal(await call("/v1/sync/root"))).toBe("missing_token");
  expect(
    await refusal(
      await call("/v1/sync/root", { headers: { authorization: "Basic dXNlcjpwYXNz" } }),
    ),
  ).toBe("missing_token");
});

test("every protected endpoint requires the token", async () => {
  const paths = [
    "/v1/sync/root",
    "/v1/sync/buckets/3",
    "/v1/subjects/person%3Aapp-a%2F1/events",
    "/v1/apps/app-a/policy",
    "/v1/apps/app-a/policy/versions",
    "/v1/apps/app-a/policy/versions/1",
    "/v1/apps/app-a/subjects/person%3Aapp-a%2F1/consent",
    `/v1/apps/app-a/consents/sha256:${"a".repeat(64)}/proof`,
  ];
  for (const path of paths) {
    expect(await refusal(await call(path)), path).toBe("missing_token");
  }
  const posts = [
    "/v1/events",
    "/v1/apps/app-a/policy/observed",
    "/v1/apps/app-a/policy/authored",
    "/v1/apps/app-a/policy/versions/1/approve",
    "/v1/apps/app-a/policy/versions/1/reject",
    "/v1/apps/app-a/consents",
    "/v1/apps/app-a/merges",
    "/v1/apps/app-a/findings",
    "/v1/apps/app-a/drift",
    "/v1/apps/app-a/csp-reports",
    "/v1/requests/r1/status",
  ];
  for (const path of posts) {
    expect(await refusal(await call(path, { body: {} })), path).toBe("missing_token");
  }
});

test("a token that is not a JWT, or names no app, is refused", async () => {
  expect(await refusal(await call("/v1/sync/root", { token: "abc.def.ghi" }))).toBe("malformed");
  expect(await refusal(await call("/v1/sync/root", { token: "not-a-token" }))).toBe("malformed");
});

test("a token of an app that is not registered is refused", async () => {
  const pair = await generateEd25519KeyPair();
  const token = await signAppToken(
    { iss: "stranger", aud: ORIGIN, exp: inSeconds(60) },
    { privateKey: pair.privateKey, kid: "k" },
  );
  expect(await refusal(await call("/v1/sync/root", { token }))).toBe("unknown_app");
});

test("a token signed with another app's key is refused", async () => {
  // app-b's key and key ID under app-a's name: app-a's key set has no such key.
  const foreignKid = await appToken("app-a", {}, { signedBy: "app-b" });
  expect(await refusal(await call("/v1/sync/root", { token: foreignKid }))).toBe("unknown_key");

  // A key nobody published, under app-a's key ID.
  const pair = await generateEd25519KeyPair();
  const forged = await signAppToken(
    { iss: "app-a", aud: ORIGIN, exp: inSeconds(60) },
    { privateKey: pair.privateKey, kid: "app-a-key" },
  );
  expect(await refusal(await call("/v1/sync/root", { token: forged }))).toBe("bad_signature");
});

test("a tampered token is refused", async () => {
  const token = await appToken("app-a");
  const [header, , signature] = token.split(".");
  const payload = btoa(JSON.stringify({ iss: "app-a", aud: ORIGIN, exp: inSeconds(290) }))
    .replaceAll("=", "")
    .replaceAll("+", "-")
    .replaceAll("/", "_");
  expect(
    await refusal(await call("/v1/sync/root", { token: `${header}.${payload}.${signature}` })),
  ).toBe("bad_signature");
});

test("expired, long-lived and misdirected tokens are refused", async () => {
  expect(
    await refusal(
      await call("/v1/sync/root", { token: await appToken("app-a", { exp: inSeconds(-120) }) }),
    ),
  ).toBe("expired");
  // Protocol §9: `exp` at most 5 minutes ahead.
  expect(
    await refusal(
      await call("/v1/sync/root", { token: await appToken("app-a", { exp: inSeconds(900) }) }),
    ),
  ).toBe("lifetime_too_long");
  expect(
    await refusal(
      await call("/v1/sync/root", {
        token: await appToken("app-a", { aud: "https://other.example" }),
      }),
    ),
  ).toBe("wrong_audience");
});

test("a token of another kind is refused", async () => {
  const identity = await appToken("app-a", {}, { typ: TOKEN_TYPES.identity });
  expect(await refusal(await call("/v1/sync/root", { token: identity }))).toBe("wrong_type");
  const plain = await appToken("app-a", {}, { typ: "JWT" });
  expect(await refusal(await call("/v1/sync/root", { token: plain }))).toBe("wrong_type");
});

test("an app whose key set cannot be loaded cannot authenticate", async () => {
  await registerApp("ghost", "https://ghost.test/.well-known/jwks.json");
  const pair = await generateEd25519KeyPair();
  const sign = () =>
    signAppToken(
      { iss: "ghost", aud: ORIGIN, exp: inSeconds(60) },
      { privateKey: pair.privateKey, kid: "k" },
    );
  expect(await refusal(await call("/v1/sync/root", { token: await sign() }))).toBe(
    "jwks_unavailable",
  );

  // Only HTTPS key sets are loaded (HTTP on the local machine aside).
  await registerApp("ghost", "http://ghost.test/.well-known/jwks.json");
  expect(await refusal(await call("/v1/sync/root", { token: await sign() }))).toBe(
    "jwks_unavailable",
  );
});

test("key sets are cached in the isolate and in KV, and refreshed when a key rotates", async () => {
  await registerApp("rotating", "https://rotating.example/.well-known/jwks.json");
  const first = await generateEd25519KeyPair();
  const second = await generateEd25519KeyPair();
  let published: Jwks = { keys: [await exportPublicJwk(first.publicKey, "k1")] };
  let fetches = 0;
  let clock = Date.now();
  const app = createApp({
    now: () => clock,
    fetch: async (url) => {
      fetches += 1;
      expect(url).toBe("https://rotating.example/.well-known/jwks.json");
      return Response.json(published);
    },
  });
  const request = async (key: CryptoKey, kid: string) => {
    const token = await signAppToken(
      { iss: "rotating", aud: ORIGIN, exp: Math.floor(clock / 1000) + 60 },
      { privateKey: key, kid },
    );
    return app.fetch(
      new Request(`${ORIGIN}/v1/sync/root`, {
        headers: { authorization: `Bearer ${token}`, [PROTOCOL_HEADER]: "0" },
      }),
      env,
    );
  };

  expect((await request(first.privateKey, "k1")).status).toBe(200);
  expect((await request(first.privateKey, "k1")).status).toBe(200);
  expect(fetches).toBe(1);
  const keys = await env.CACHE.list({ prefix: "jwks:" });
  expect(keys.keys.length).toBeGreaterThan(0);

  // The app rotates. A token under the new key makes core ask again, but not while its copy is
  // only seconds old: an unknown key ID must not turn into a request to the app every time.
  published = { keys: [await exportPublicJwk(second.publicKey, "k2")] };
  expect((await request(second.privateKey, "k2")).status).toBe(401);
  expect(fetches).toBe(1);
  clock += 31_000;
  expect((await request(second.privateKey, "k2")).status).toBe(200);
  expect(fetches).toBe(2);
  // The retired key is gone with the refreshed set.
  expect((await request(first.privateKey, "k1")).status).toBe(401);

  // After the cache lifetime the set is loaded again without being asked.
  clock += 301_000;
  expect((await request(second.privateKey, "k2")).status).toBe(200);
  expect(fetches).toBe(3);
});

test("requests must name a protocol version core speaks", async () => {
  for (const protocol of [null, "1", "", "0.1"]) {
    const { status, body, response } = await callJson("/v1/sync/root", { as: "app-a", protocol });
    expect(status).toBe(400);
    expect(problemCode(body as Problem)).toBe("unsupported_protocol_version");
    expect(body).toMatchObject({ supported: [0] });
    expect(response.headers.get(PROTOCOL_HEADER)).toBe("0");
    expect(response.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
  }
  // Outside the API the header may be absent, but not wrong.
  expect((await call("/", { protocol: null })).status).toBe(200);
  expect((await call(JWKS_PATH, { protocol: null })).status).toBe(200);
  expect((await call(JWKS_PATH, { protocol: "7" })).status).toBe(400);
});

test("unknown paths and methods answer with a problem document", async () => {
  for (const response of [
    await call("/v1/nothing", { as: "app-a" }),
    await call("/nothing", { protocol: null }),
    await call("/v1/sync/root", { as: "app-a", method: "DELETE" }),
  ]) {
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect(response.headers.get(PROTOCOL_HEADER)).toBe("0");
    expect(problemCode((await response.json()) as Problem)).toBe("not_found");
  }
});

test("core publishes its signing key, and only the public half", async () => {
  const response = await call(JWKS_PATH, { protocol: null });
  expect(response.status).toBe(200);
  expect(response.headers.get(PROTOCOL_HEADER)).toBe("0");
  const jwks = (await response.json()) as Jwks;
  expect(jwks.keys).toHaveLength(1);
  expect(jwks.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA", use: "sig" });
  expect(Object.keys(jwks.keys[0] ?? {}).toSorted()).toEqual([
    "alg",
    "crv",
    "kid",
    "kty",
    "use",
    "x",
  ]);
  expect(JSON.stringify(jwks)).not.toContain((JSON.parse(env.SIGNING_KEY) as { d: string }).d);
});

test("retired keys stay published; a missing signing key is an error without detail of it", async () => {
  const retired = await exportPublicJwk((await generateEd25519KeyPair()).publicKey, "old");
  const app = createApp();
  const withRetired = await app.fetch(new Request(`${ORIGIN}${JWKS_PATH}`), {
    ...env,
    RETIRED_PUBLIC_KEYS: JSON.stringify({ keys: [retired, { kty: "RSA", n: "x", e: "AQAB" }] }),
  });
  const jwks = (await withRetired.json()) as Jwks;
  expect(jwks.keys.map((key) => key.kid)).toEqual([jwks.keys[0]?.kid, "old"]);

  for (const SIGNING_KEY of ["", "not json", JSON.stringify({ kty: "OKP", crv: "Ed25519" })]) {
    const response = await app.fetch(new Request(`${ORIGIN}${JWKS_PATH}`), { ...env, SIGNING_KEY });
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE);
    expect(problemCode((await response.json()) as Problem)).toBe("internal");
  }
});

test("what core signs verifies against the key set it publishes", async () => {
  const store = await testStore();
  expect(await store.getApp("app-a")).not.toBeNull();
  // Core signs the session it issues for an app's identity token.
  const token = await userSession({ app: "app-a", user: "1" });
  const jwks = (await (await call(JWKS_PATH, { protocol: null })).json()) as Jwks;
  const { header, claims } = await verifyWithJwks(token, jwks, { typ: SESSION_TOKEN_TYPE });
  expect(header.kid).toBe(jwks.keys[0]?.kid);
  expect(claims).toMatchObject({ iss: ORIGIN, app: "app-a", sub: "person:app-a/1" });
});
