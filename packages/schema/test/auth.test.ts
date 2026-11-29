import * as v from "valibot";
import { beforeAll, describe, expect, test } from "vitest";
import {
  AuthError,
  base64UrlDecode,
  base64UrlEncode,
  checkJwt,
  CiTokenClaimsSchema,
  decodeJws,
  ed25519Thumbprint,
  exportPrivateJwk,
  exportPublicJwk,
  fetchJwks,
  generateEd25519KeyPair,
  GITHUB_OIDC_ISSUER,
  hashString,
  IdentityTokenClaimsSchema,
  importPrivateJwk,
  importPublicJwk,
  jwkAlgorithm,
  JwksSchema,
  matchesCiTrust,
  remoteJwks,
  signAppToken,
  signEntitlementToken,
  signIdentityToken,
  signJws,
  signJwt,
  signRequest,
  SIGNATURE_HEADER,
  TOKEN_TYPES,
  unverifiedIssuer,
  verifyAppToken,
  verifyEntitlementToken,
  verifyIdentityToken,
  verifyJws,
  verifyJwt,
  verifySignedRequest,
  verifyWithJwks,
  type AuthErrorCode,
  type Ed25519PublicJwk,
  type FetchLike,
  type IdentityTokenClaims,
  type Jwks,
} from "../src/index.ts";
import { h } from "./fixtures.ts";

/** Asserts that the promise rejects with an AuthError of the given code. */
async function rejects(promise: Promise<unknown>, code: AuthErrorCode): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AuthError);
  expect((error as AuthError).code).toBe(code);
}

const NOW = Date.UTC(2026, 10, 28, 17, 0, 0);
const now = NOW / 1000;

let app: CryptoKeyPair;
let appJwk: Ed25519PublicJwk;
let appJwks: Jwks;
let other: CryptoKeyPair;
let otherJwks: Jwks;

beforeAll(async () => {
  app = await generateEd25519KeyPair();
  appJwk = await exportPublicJwk(app.publicKey);
  appJwks = { keys: [appJwk] };
  other = await generateEd25519KeyPair();
  otherJwks = { keys: [await exportPublicJwk(other.publicKey)] };
});

describe("base64url", () => {
  test("round trip without padding", () => {
    for (const length of [0, 1, 2, 3, 4, 31, 32, 64]) {
      const bytes = Uint8Array.from({ length }, (_unused, index) => (index * 37 + 251) % 256);
      const encoded = base64UrlEncode(bytes);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(base64UrlDecode(encoded)).toEqual(bytes);
    }
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff]))).toBe("-_8");
    expect(base64UrlEncode("€")).toBe("4oKs");
  });

  test("rejects other alphabets, padding and impossible lengths", () => {
    for (const bad of ["+/8=", "ab=", "a", "a b", "é"]) {
      expect(() => base64UrlDecode(bad)).toThrow(TypeError);
    }
  });
});

describe("JWS with EdDSA (§1; RFC 8037 Appendix A)", () => {
  const rfc = {
    kty: "OKP",
    crv: "Ed25519",
    d: "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
    x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  };
  const rfcToken =
    "eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc.hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg";

  test("signs the RFC 8037 A.4 example to the same token", async () => {
    const key = await importPrivateJwk(rfc);
    expect(await signJws("Example of Ed25519 signing", key)).toBe(rfcToken);
  });

  test("verifies the RFC 8037 A.5 example", async () => {
    const key = await importPublicJwk({ kty: "OKP", crv: "Ed25519", x: rfc.x });
    const { header, payload } = await verifyJws(rfcToken, key);
    expect(header).toEqual({ alg: "EdDSA" });
    expect(new TextDecoder().decode(payload)).toBe("Example of Ed25519 signing");
  });

  test("the RFC 8037 A.3 thumbprint", async () => {
    expect(await ed25519Thumbprint(rfc.x)).toBe("kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k");
  });

  test("sign and verify with kid and typ in the header", async () => {
    const token = await signJws(new Uint8Array([1, 2, 3]), app.privateKey, { kid: "k1", typ: "x" });
    const verified = await verifyJws(token, app.publicKey);
    expect(verified.header).toEqual({ alg: "EdDSA", kid: "k1", typ: "x" });
    expect(verified.payload).toEqual(new Uint8Array([1, 2, 3]));
  });

  test("a changed payload, header or signature does not verify", async () => {
    const token = await signJws("payload", app.privateKey);
    const [header = "", payload = "", signature = ""] = token.split(".");
    await rejects(
      verifyJws(`${header}.${base64UrlEncode("payloae")}.${signature}`, app.publicKey),
      "bad_signature",
    );
    await rejects(
      verifyJws(
        `${base64UrlEncode('{"alg":"EdDSA","kid":"x"}')}.${payload}.${signature}`,
        app.publicKey,
      ),
      "bad_signature",
    );
    const flipped = base64UrlDecode(signature);
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    await rejects(
      verifyJws(`${header}.${payload}.${base64UrlEncode(flipped)}`, app.publicKey),
      "bad_signature",
    );
    await rejects(verifyJws(`${header}.${payload}.`, app.publicKey), "bad_signature");
  });

  test("another key does not verify", async () => {
    await rejects(verifyJws(await signJws("x", app.privateKey), other.publicKey), "bad_signature");
  });

  test("rejects alg none and algorithms that are not accepted", async () => {
    const payload = base64UrlEncode("{}");
    await rejects(
      verifyJws(`${base64UrlEncode('{"alg":"none"}')}.${payload}.`, app.publicKey),
      "unsupported_algorithm",
    );
    await rejects(
      verifyJws(`${base64UrlEncode('{"alg":"HS256"}')}.${payload}.AAAA`, app.publicKey),
      "unsupported_algorithm",
    );
    await rejects(
      verifyJws(`${base64UrlEncode('{"alg":"RS256"}')}.${payload}.AAAA`, app.publicKey),
      "unsupported_algorithm",
    );
  });

  test.each(["", "a.b", "a.b.c.d", "!!!.e30.AAAA", "e30.e30.AAAA", "W10.e30.AAAA"])(
    "rejects the malformed token %j",
    async (token) => {
      await rejects(verifyJws(token, app.publicKey), "malformed");
      expect(() => decodeJws(token)).toThrow(AuthError);
    },
  );
});

describe("keys (§1, §9)", () => {
  test("exports a public JWK with the thumbprint as kid", async () => {
    expect(appJwk).toEqual({
      kty: "OKP",
      crv: "Ed25519",
      x: appJwk.x,
      kid: await ed25519Thumbprint(appJwk.x),
      alg: "EdDSA",
      use: "sig",
    });
    expect("d" in appJwk).toBe(false);
    expect((await exportPublicJwk(app.publicKey, "2026-11")).kid).toBe("2026-11");
    expect(v.is(JwksSchema, appJwks)).toBe(true);
  });

  test("a private JWK round-trips and signs for the same public key", async () => {
    const jwk = await exportPrivateJwk(app.privateKey);
    expect(jwk.x).toBe(appJwk.x);
    const key = await importPrivateJwk(jwk);
    expect(key.extractable).toBe(false);
    await expect(verifyJws(await signJws("x", key), app.publicKey)).resolves.toBeDefined();
  });

  test("refuses keys of other kinds", async () => {
    await expect(importPrivateJwk({ kty: "OKP", crv: "Ed25519", x: appJwk.x })).rejects.toThrow(
      TypeError,
    );
    await rejects(importPublicJwk({ kty: "EC", crv: "P-256", x: "AA" }), "unsupported_algorithm");
    await rejects(importPublicJwk({ kty: "OKP", crv: "Ed25519", x: "AA" }), "unknown_key");
    expect(jwkAlgorithm({ kty: "OKP", crv: "X25519", x: "AA" })).toBeUndefined();
    expect(jwkAlgorithm({ ...appJwk, use: "enc" })).toBeUndefined();
    expect(jwkAlgorithm({ ...appJwk, alg: "ES256" })).toBeUndefined();
    expect(jwkAlgorithm(appJwk)).toBe("EdDSA");
    expect(jwkAlgorithm({ kty: "RSA", n: "AA", e: "AQAB" })).toBe("RS256");
  });
});

describe("JWT (§9)", () => {
  const claims = { iss: "example", aud: "https://core.example", exp: now + 60 };

  test("sign and verify", async () => {
    const token = await signJwt(claims, app.privateKey, { kid: appJwk.kid });
    const verified = await verifyJwt(token, app.publicKey, { now: NOW });
    expect(verified.claims).toEqual(claims);
    expect(verified.header).toEqual({ alg: "EdDSA", typ: "JWT", kid: appJwk.kid });
  });

  test("exp is required and enforced, with a tolerance", async () => {
    const sign = (exp: unknown): Promise<string> => signJwt({ exp }, app.privateKey);
    await rejects(verifyJwt(await sign(undefined), app.publicKey, { now: NOW }), "invalid_claims");
    await rejects(verifyJwt(await sign("soon"), app.publicKey, { now: NOW }), "invalid_claims");
    await rejects(verifyJwt(await sign(now - 31), app.publicKey, { now: NOW }), "expired");
    await expect(
      verifyJwt(await sign(now - 29), app.publicKey, { now: NOW }),
    ).resolves.toBeDefined();
    await rejects(
      verifyJwt(await sign(now - 1), app.publicKey, { now: NOW, clockToleranceSec: 0 }),
      "expired",
    );
  });

  test("exp at most 5 minutes ahead when a maximum lifetime is set", async () => {
    const options = { now: NOW, maxLifetimeSec: 300, clockToleranceSec: 0 };
    const sign = (exp: number): Promise<string> => signJwt({ exp }, app.privateKey);
    await expect(verifyJwt(await sign(now + 300), app.publicKey, options)).resolves.toBeDefined();
    await rejects(verifyJwt(await sign(now + 301), app.publicKey, options), "lifetime_too_long");
    await expect(
      verifyJwt(await sign(now + 3600), app.publicKey, { now: NOW }),
    ).resolves.toBeDefined();
  });

  test("nbf, iss, aud and typ", async () => {
    const token = await signJwt({ ...claims, nbf: now + 120 }, app.privateKey);
    await rejects(verifyJwt(token, app.publicKey, { now: NOW }), "not_yet_valid");
    const good = await signJwt(claims, app.privateKey, { typ: "a+jwt" });
    await rejects(verifyJwt(good, app.publicKey, { now: NOW, issuer: "other" }), "wrong_issuer");
    await rejects(verifyJwt(good, app.publicKey, { now: NOW, audience: "x" }), "wrong_audience");
    await rejects(verifyJwt(good, app.publicKey, { now: NOW, typ: "b+jwt" }), "wrong_type");
    await expect(
      verifyJwt(good, app.publicKey, {
        now: NOW,
        issuer: "example",
        audience: "https://core.example",
        typ: "a+jwt",
      }),
    ).resolves.toBeDefined();
    const list = await signJwt({ ...claims, aud: ["a", "b"] }, app.privateKey);
    await expect(
      verifyJwt(list, app.publicKey, { now: NOW, audience: "b" }),
    ).resolves.toBeDefined();
  });

  test("the signature is checked before the claims", async () => {
    const token = await signJwt({ exp: now - 1000 }, other.privateKey);
    await rejects(verifyJwt(token, app.publicKey, { now: NOW }), "bad_signature");
  });

  test("a payload that is not a JSON object is malformed", async () => {
    await rejects(verifyJwt(await signJws("[1]", app.privateKey), app.publicKey), "malformed");
    await rejects(verifyJwt(await signJws("nope", app.privateKey), app.publicKey), "malformed");
  });

  test("checkJwt accepts a Date for now", () => {
    expect(() =>
      checkJwt({ alg: "EdDSA" }, { exp: now + 1 }, { now: new Date(NOW) }),
    ).not.toThrow();
  });
});

describe("verifyWithJwks (§9)", () => {
  const claims = { iss: "example", exp: now + 60 };

  test("finds the key by kid among several", async () => {
    const token = await signJwt(claims, app.privateKey, { kid: appJwk.kid });
    const jwks = { keys: [...otherJwks.keys, appJwk] };
    expect((await verifyWithJwks(token, jwks, { now: NOW })).claims).toEqual(claims);
  });

  test("without a kid every fitting key is tried", async () => {
    const token = await signJwt(claims, app.privateKey);
    const jwks = { keys: [...otherJwks.keys, appJwk] };
    expect((await verifyWithJwks(token, jwks, { now: NOW })).claims).toEqual(claims);
  });

  test("an unknown kid, an empty set and a wrong key", async () => {
    const token = await signJwt(claims, app.privateKey, { kid: appJwk.kid });
    await rejects(verifyWithJwks(token, otherJwks, { now: NOW }), "unknown_key");
    await rejects(verifyWithJwks(token, { keys: [] }, { now: NOW }), "unknown_key");
    const forged = await signJwt(claims, other.privateKey, { kid: appJwk.kid });
    await rejects(verifyWithJwks(forged, appJwks, { now: NOW }), "bad_signature");
  });

  test("the keys can come from an injected loader", async () => {
    const token = await signJwt(claims, app.privateKey, { kid: appJwk.kid });
    let calls = 0;
    const verified = await verifyWithJwks(
      token,
      () => {
        calls += 1;
        return Promise.resolve(appJwks);
      },
      { now: NOW },
    );
    expect(verified.claims).toEqual(claims);
    expect(calls).toBe(1);
  });

  test("the keys can be fetched with an injected fetch", async () => {
    const requested: string[] = [];
    const fetchFn: FetchLike = (url) => {
      requested.push(url);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(appJwks) });
    };
    const token = await signJwt(claims, app.privateKey, { kid: appJwk.kid });
    const source = remoteJwks("https://app.example/.well-known/jwks.json", fetchFn);
    expect((await verifyWithJwks(token, source, { now: NOW })).claims).toEqual(claims);
    expect(requested).toEqual(["https://app.example/.well-known/jwks.json"]);
  });

  test("a key set that cannot be loaded or is malformed", async () => {
    const failing: FetchLike = () => Promise.reject(new Error("offline"));
    const notFound: FetchLike = () =>
      Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    const garbage: FetchLike = () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ keys: "none" }) });
    for (const fetchFn of [failing, notFound, garbage]) {
      await rejects(fetchJwks("https://app.example/jwks", fetchFn), "jwks_unavailable");
    }
    const token = await signJwt(claims, app.privateKey);
    await rejects(
      verifyWithJwks(token, remoteJwks("https://app.example/jwks", failing), { now: NOW }),
      "jwks_unavailable",
    );
  });

  test("RS256 is verified only when asked for (GitHub Actions OIDC, Cloudflare Access)", async () => {
    const rsa = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", rsa.publicKey);
    const jwks = {
      keys: [{ kty: "RSA", n: jwk.n ?? "", e: jwk.e ?? "", kid: "gh", alg: "RS256" }],
    };
    const ciClaims = {
      iss: GITHUB_OIDC_ISSUER,
      aud: "https://core.example",
      repository: "Example/App",
      ref: "refs/heads/main",
      exp: now + 60,
    };
    const signingInput = `${base64UrlEncode('{"alg":"RS256","kid":"gh"}')}.${base64UrlEncode(JSON.stringify(ciClaims))}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      rsa.privateKey,
      new TextEncoder().encode(signingInput),
    );
    const token = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

    await rejects(verifyWithJwks(token, jwks, { now: NOW }), "unsupported_algorithm");
    const verified = await verifyWithJwks(token, jwks, {
      now: NOW,
      algorithms: ["RS256"],
      issuer: GITHUB_OIDC_ISSUER,
      audience: "https://core.example",
    });
    const parsed = v.parse(CiTokenClaimsSchema, verified.claims);
    expect(matchesCiTrust(parsed, { repository: "example/app", ref: "refs/heads/main" })).toBe(
      true,
    );
    expect(matchesCiTrust(parsed, { repository: "example/app", ref: "refs/heads/dev" })).toBe(
      false,
    );
    expect(matchesCiTrust(parsed, { repository: "example/other", ref: "refs/heads/main" })).toBe(
      false,
    );
    expect(
      matchesCiTrust(parsed, {
        repository: "example/app",
        ref: "refs/heads/main",
        environment: "production",
      }),
    ).toBe(false);
    expect(
      matchesCiTrust(
        { ...parsed, environment: "production" },
        { repository: "example/app", ref: "refs/heads/main", environment: "production" },
      ),
    ).toBe(true);
    // An EdDSA token is not accepted where only RS256 is.
    const eddsa = await signJwt(ciClaims, app.privateKey);
    await rejects(
      verifyWithJwks(eddsa, appJwks, { now: NOW, algorithms: ["RS256"] }),
      "unsupported_algorithm",
    );
  });
});

describe("app server token (§9)", () => {
  const claims = { iss: "example", aud: "https://core.example", exp: now + 300, jti: "t1" };

  test("round trip", async () => {
    const signer = { privateKey: app.privateKey, kid: appJwk.kid };
    const token = await signAppToken(claims, signer);
    expect(decodeJws(token).header).toEqual({
      alg: "EdDSA",
      typ: TOKEN_TYPES.app,
      kid: appJwk.kid,
    });
    expect(unverifiedIssuer(token)).toBe("example");
    expect(
      await verifyAppToken(token, appJwks, { now: NOW, audience: "https://core.example" }),
    ).toEqual(claims);
  });

  test("exp at most 5 minutes", async () => {
    const token = await signAppToken(
      { ...claims, exp: now + 600 },
      { privateKey: app.privateKey, kid: appJwk.kid },
    );
    await rejects(verifyAppToken(token, appJwks, { now: NOW }), "lifetime_too_long");
  });

  test("wrong audience, another app's key, an expired token", async () => {
    const signer = { privateKey: app.privateKey, kid: appJwk.kid };
    const token = await signAppToken(claims, signer);
    await rejects(
      verifyAppToken(token, appJwks, { now: NOW, audience: "https://x" }),
      "wrong_audience",
    );
    await rejects(verifyAppToken(token, otherJwks, { now: NOW }), "unknown_key");
    await rejects(verifyAppToken(token, appJwks, { now: NOW + 400_000 }), "expired");
  });

  test("a token of another type is not an app token", async () => {
    const plain = await signJwt(claims, app.privateKey, { kid: appJwk.kid });
    await rejects(verifyAppToken(plain, appJwks, { now: NOW }), "wrong_type");
  });

  test("claims are validated on both sides", async () => {
    const signer = { privateKey: app.privateKey, kid: appJwk.kid };
    await rejects(signAppToken({ ...claims, iss: "Not A Slug" }, signer), "invalid_claims");
    const token = await signJwt({ iss: "example", exp: now + 60 }, app.privateKey, {
      kid: appJwk.kid,
      typ: TOKEN_TYPES.app,
    });
    await rejects(verifyAppToken(token, appJwks, { now: NOW }), "invalid_claims");
  });

  test("unverifiedIssuer of garbage is undefined", () => {
    expect(unverifiedIssuer("garbage")).toBeUndefined();
    expect(unverifiedIssuer(`e30.${base64UrlEncode('{"iss":7}')}.AAAA`)).toBeUndefined();
  });
});

describe("identity token (§9)", () => {
  const claims: IdentityTokenClaims = {
    iss: "example",
    sub: "person:example/8841",
    sbj: "org:example/inst_5512",
    auth: ["terms.accept", "privacy.manage"],
    org: "org:example/inst_5512",
    exp: now + 300,
    jti: "0d4a6a0e",
  };

  test("round trip with sub, sbj, auth, org, exp, jti", async () => {
    const signer = { privateKey: app.privateKey, kid: appJwk.kid };
    const token = await signIdentityToken(claims, signer);
    expect(decodeJws(token).header.typ).toBe(TOKEN_TYPES.identity);
    expect(await verifyIdentityToken(token, appJwks, { now: NOW })).toEqual(claims);
  });

  test("org is optional; a person may act for itself", () => {
    const { org: _org, ...own } = { ...claims, sbj: "person:example/8841" };
    expect(v.is(IdentityTokenClaimsSchema, own)).toBe(true);
    expect(v.is(IdentityTokenClaimsSchema, { ...own, sbj: "device:sub_3kTm" })).toBe(true);
  });

  test.each<[string, Record<string, unknown>]>([
    ["sub is not a person", { sub: "org:example/inst_5512" }],
    ["sub of another app", { sub: "person:other/8841" }],
    ["sbj of another app", { sbj: "person:other/1" }],
    ["org of another app", { org: "org:other/1" }],
    ["org is not an organisation", { org: "person:example/1" }],
    ["unknown scope", { auth: ["admin"] }],
    ["no scopes", { auth: [] }],
    ["no jti", { jti: undefined }],
    ["no exp", { exp: undefined }],
    ["no sbj", { sbj: undefined }],
    ["iss is not a slug", { iss: "https://app.example" }],
  ])("rejects: %s", (_name, change) => {
    expect(v.is(IdentityTokenClaimsSchema, { ...claims, ...change })).toBe(false);
  });

  test("exp at most 5 minutes, and not an app token", async () => {
    const signer = { privateKey: app.privateKey, kid: appJwk.kid };
    const long = await signIdentityToken({ ...claims, exp: now + 3600 }, signer);
    await rejects(verifyIdentityToken(long, appJwks, { now: NOW }), "lifetime_too_long");
    const token = await signIdentityToken(claims, signer);
    await rejects(verifyAppToken(token, appJwks, { now: NOW }), "wrong_type");
    const appToken = await signAppToken(
      { iss: "example", aud: "https://core.example", exp: now + 60 },
      signer,
    );
    await rejects(verifyIdentityToken(appToken, appJwks, { now: NOW }), "wrong_type");
  });

  test("a token signed with another app's key is refused", async () => {
    const token = await signIdentityToken(claims, {
      privateKey: other.privateKey,
      kid: appJwk.kid,
    });
    await rejects(verifyIdentityToken(token, appJwks, { now: NOW }), "bad_signature");
  });
});

describe("entitlement token (§8)", () => {
  test("round trip", async () => {
    const claims = {
      iss: "https://core.example",
      sub: "device:sub_3kTm",
      ent: ["cat/google/analytics", "example/newsletter"],
      manifest: h("7"),
      iat: now,
      exp: now + 120,
    };
    const signer = { privateKey: app.privateKey, kid: appJwk.kid };
    const token = await signEntitlementToken(claims, signer);
    expect(decodeJws(token).header.typ).toBe(TOKEN_TYPES.entitlements);
    expect(
      await verifyEntitlementToken(token, appJwks, { now: NOW, issuer: "https://core.example" }),
    ).toEqual(claims);
    await rejects(verifyEntitlementToken(token, appJwks, { now: NOW + 200_000 }), "expired");
    await rejects(
      signEntitlementToken({ ...claims, ent: ["not a purpose"] }, signer),
      "invalid_claims",
    );
  });
});

describe("request signing, core to app (§9)", () => {
  const request = {
    method: "POST",
    url: "https://app.example/consentedge/webhooks",
    body: '{"v":0,"type":"sync.poke"}',
  };
  const sign = (overrides: Partial<Parameters<typeof signRequest>[1]> = {}): Promise<string> =>
    signRequest(request, {
      privateKey: app.privateKey,
      kid: appJwk.kid,
      issuer: "https://core.example",
      audience: "example",
      now: NOW,
      ...overrides,
    });
  const options = { now: NOW, issuer: "https://core.example", audience: "example" };

  test("header name", () => {
    expect(SIGNATURE_HEADER).toBe("Consentedge-Signature");
  });

  test("round trip binds method, URL and body", async () => {
    const signature = await sign({ jti: "d1" });
    const claims = await verifySignedRequest({ ...request, signature }, appJwks, options);
    expect(claims).toEqual({
      iss: "https://core.example",
      aud: "example",
      htm: "POST",
      htu: request.url,
      bh: await hashString(request.body),
      iat: now,
      exp: now + 60,
      jti: "d1",
    });
    expect(decodeJws(signature).header.typ).toBe(TOKEN_TYPES.request);
  });

  test("the body may be bytes, and the method any case", async () => {
    const signature = await sign();
    const bytes = new TextEncoder().encode(request.body);
    await expect(
      verifySignedRequest(
        { method: "post", url: request.url, body: bytes, signature },
        appJwks,
        options,
      ),
    ).resolves.toBeDefined();
  });

  test("a request without a body signs the hash of the empty string", async () => {
    const get = { method: "GET", url: "https://app.example/consentedge/requests/req_1" };
    const signature = await signRequest(get, {
      privateKey: app.privateKey,
      kid: appJwk.kid,
      issuer: "https://core.example",
      now: NOW,
    });
    const claims = await verifySignedRequest({ ...get, signature }, appJwks, { now: NOW });
    expect(claims.bh).toBe(await hashString(""));
    expect(claims.jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  test.each<[string, Partial<typeof request>]>([
    ["body", { body: '{"v":0,"type":"policy.published"}' }],
    ["method", { method: "PUT" }],
    ["path", { url: "https://app.example/consentedge/erase" }],
    ["host", { url: "https://evil.example/consentedge/webhooks" }],
    ["query", { url: "https://app.example/consentedge/webhooks?x=1" }],
  ])("a changed %s is a mismatch", async (_name, change) => {
    const signature = await sign();
    await rejects(
      verifySignedRequest({ ...request, ...change, signature }, appJwks, options),
      "request_mismatch",
    );
  });

  test("missing, expired, foreign and mistyped signatures", async () => {
    await rejects(
      verifySignedRequest({ ...request, signature: null }, appJwks, options),
      "malformed",
    );
    await rejects(
      verifySignedRequest({ ...request, signature: "" }, appJwks, options),
      "malformed",
    );
    const signature = await sign();
    await rejects(
      verifySignedRequest({ ...request, signature }, appJwks, { ...options, now: NOW + 120_000 }),
      "expired",
    );
    await rejects(
      verifySignedRequest({ ...request, signature }, otherJwks, options),
      "unknown_key",
    );
    await rejects(
      verifySignedRequest({ ...request, signature }, appJwks, { ...options, audience: "other" }),
      "wrong_audience",
    );
    await rejects(
      verifySignedRequest({ ...request, signature }, appJwks, { ...options, issuer: "https://x" }),
      "wrong_issuer",
    );
    const appToken = await signAppToken(
      { iss: "example", aud: "example", exp: now + 60 },
      { privateKey: app.privateKey, kid: appJwk.kid },
    );
    await rejects(
      verifySignedRequest({ ...request, signature: appToken }, appJwks, options),
      "wrong_type",
    );
  });

  test("a relative request URL cannot match", async () => {
    const signature = await sign();
    await rejects(
      verifySignedRequest(
        { ...request, url: "/consentedge/webhooks", signature },
        appJwks,
        options,
      ),
      "request_mismatch",
    );
  });
});
