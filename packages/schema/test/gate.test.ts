import * as v from "valibot";
import { beforeAll, describe, expect, test } from "vitest";
import {
  APP_WELL_KNOWN,
  AuthError,
  clientRequestKind,
  compareProcessed,
  CONSENT_BUTTON_LABELS,
  CONSENT_BUTTONS,
  CONSENT_BUTTONS_PLACEMENT,
  CONSENT_HEADER,
  consentChoices,
  consentRequiredProblem,
  ConsentTokenClaimsSchema,
  decideAll,
  declarationNotOfferedProblem,
  decodeJws,
  eventId,
  exportPublicJwk,
  formatProcessed,
  GATE_WELL_KNOWN,
  generateEd25519KeyPair,
  IDENTITY_HEADER,
  IDENTITY_NONE,
  IdentityAssertionClaimsSchema,
  IdentityResponseSchema,
  isOwnCookie,
  mayConsent,
  newVisitorSubject,
  NOT_OFFERED_WARNING,
  parseProcessed,
  partyClearCookie,
  partySetCookie,
  PRIVACY_MD_CONTENT_TYPE,
  problemCode,
  PROCESSED_HEADER,
  RETURN_PARAMETER,
  routeAction,
  SCRIPT_DECLARATION_ATTRIBUTE,
  signConsentReceipt,
  signConsentToken,
  signGateToken,
  signIdentityAssertion,
  signPartyCookie,
  signVisitorCookie,
  TOKEN_TYPES,
  verifyConsentReceipt,
  verifyConsentToken,
  verifyGateToken,
  verifyIdentityAssertion,
  verifyPartyCookie,
  verifyVisitorCookie,
  VISITOR_COOKIE,
  visitorCookieMaxAge,
  visitorClearCookie,
  visitorCookieName,
  visitorSetCookie,
  WELL_KNOWN_PREFIX,
  type AuthErrorCode,
  type ConsentState,
  type Jwks,
  type OfferedDeclaration,
  cookieDecision,
  IDENTITY_COOKIE,
  IDENTITY_COOKIE_INSECURE,
  PARTY_COOKIE,
  PARTY_COOKIE_INSECURE,
  VISITOR_COOKIE_INSECURE,
  OWN_COOKIE_PATTERNS,
  PAGE_TOKEN_MAX_AGE_SEC,
  pagePressedTooEarly,
  signPageToken,
  verifyPageToken,
} from "../src/index.ts";
import { at, DE, exampleConsent, h, JP, US_CA } from "./fixtures.ts";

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
const ORIGIN = "https://www.example";

let gate: CryptoKeyPair;
let retired: CryptoKeyPair;
let gateKid: string;
let retiredKid: string;
let gateJwks: Jwks;
let app: CryptoKeyPair;
let appJwks: Jwks;
let appKid: string;

beforeAll(async () => {
  [gate, retired, app] = await Promise.all([
    generateEd25519KeyPair(),
    generateEd25519KeyPair(),
    generateEd25519KeyPair(),
  ]);
  const [current, old, appJwk] = await Promise.all([
    exportPublicJwk(gate.publicKey),
    exportPublicJwk(retired.publicKey),
    exportPublicJwk(app.publicKey),
  ]);
  gateKid = current.kid;
  retiredKid = old.kid;
  appKid = appJwk.kid;
  gateJwks = { keys: [current, old] };
  appJwks = { keys: [appJwk] };
});

const YEAR_SEC = 365 * 86_400;

function state(subject: string): ConsentState {
  return {
    subject,
    policyVersion: 3,
    consentVersion: 2,
    digest: h("d"),
    answered: { version: 3, at: at(0) },
    presented: ["newsletter", "performance-tracking"],
    grants: {
      newsletter: { state: "declined" },
      "performance-tracking": { state: "granted", revision: 2, since: at(0) },
    },
  };
}

describe("names of the middleware contract (§12)", () => {
  test("headers", () => {
    expect(IDENTITY_HEADER).toBe("Consentedge-Identity");
    expect(IDENTITY_NONE).toBe("none");
    expect(PROCESSED_HEADER).toBe("Consentedge-Processed");
    expect(CONSENT_HEADER).toBe("Consentedge-Consent");
    expect(SCRIPT_DECLARATION_ATTRIBUTE).toBe("data-consentedge-declaration");
    expect(RETURN_PARAMETER).toBe("return");
  });

  test("well-known paths: what the app serves and what the middleware answers", () => {
    expect(APP_WELL_KNOWN).toEqual({
      privacy: "/.well-known/consentedge/PRIVACY.md",
      routeMap: "/.well-known/consentedge/routes.json",
      identity: "/.well-known/consentedge/identity",
    });
    expect(GATE_WELL_KNOWN).toEqual({
      jwks: "/.well-known/consentedge/gate-jwks.json",
      consent: "/.well-known/consentedge/consent",
      policy: "/.well-known/consentedge/policy",
      merge: "/.well-known/consentedge/merge",
      cspReport: "/.well-known/consentedge/csp-report",
      report: "/.well-known/consentedge/report",
      poke: "/.well-known/consentedge/poke",
      script: "/.well-known/consentedge/gate.js",
    });
    const all = [...Object.values(APP_WELL_KNOWN), ...Object.values(GATE_WELL_KNOWN)];
    expect(new Set(all).size).toBe(all.length);
    for (const path of all) expect(path.startsWith(WELL_KNOWN_PREFIX)).toBe(true);
    expect(PRIVACY_MD_CONTENT_TYPE).toBe("text/markdown; charset=utf-8");
  });
});

describe("the visitor cookie (§12)", () => {
  test("a new visitor is 128 random bits, derived from nothing", () => {
    const first = newVisitorSubject();
    expect(first).toMatch(/^device:[A-Za-z0-9_-]{22}$/);
    expect(newVisitorSubject()).not.toBe(first);
  });

  test("attributes: first-party, HttpOnly, host-bound, no Domain", () => {
    expect(VISITOR_COOKIE).toBe("__Host-consentedge");
    expect(visitorCookieName(false)).toBe("consentedge");
    expect(visitorSetCookie("tok", { secure: true, maxAge: YEAR_SEC })).toBe(
      "__Host-consentedge=tok; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure",
    );
    expect(visitorSetCookie("tok", { secure: false, maxAge: 60 })).toBe(
      "consentedge=tok; Path=/; Max-Age=60; HttpOnly; SameSite=Lax",
    );
    for (const maxAge of [0, -1, 1.5, Number.NaN]) {
      expect(() => visitorSetCookie("tok", { secure: true, maxAge })).toThrow(RangeError);
    }
    expect(visitorClearCookie({ secure: true })).toBe(
      "__Host-consentedge=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
    );
    expect(visitorSetCookie("tok", { secure: true, maxAge: 60 })).not.toContain("Domain");
  });

  test("the lifetime is the validity, counted from the last answer", () => {
    const answeredAt = Date.parse(at(0));
    const visitor = state("device:x");
    // The default validity is one year, counted as 365 days.
    expect(visitorCookieMaxAge(visitor, undefined, answeredAt)).toBe(YEAR_SEC);
    expect(visitorCookieMaxAge(visitor, "P1Y", answeredAt + 86_400_000)).toBe(YEAR_SEC - 86_400);
    expect(visitorCookieMaxAge(visitor, "P30D", answeredAt + 500)).toBe(30 * 86_400);
    // It is not renewed by being set again: it ends when the consent does.
    expect(visitorCookieMaxAge(visitor, "P30D", answeredAt + 30 * 86_400_000)).toBe(0);
    expect(visitorCookieMaxAge(visitor, "P30D", answeredAt + 31 * 86_400_000)).toBe(0);
    expect(visitorCookieMaxAge({ answered: null }, "P1Y", answeredAt)).toBe(0);
    expect(() => visitorCookieMaxAge(visitor, "a year", answeredAt)).toThrow(TypeError);
  });

  test("the middleware's own cookies are recognised by name", () => {
    const names = [
      VISITOR_COOKIE,
      VISITOR_COOKIE_INSECURE,
      IDENTITY_COOKIE,
      IDENTITY_COOKIE_INSECURE,
      PARTY_COOKIE,
      PARTY_COOKIE_INSECURE,
    ];
    expect([...OWN_COOKIE_PATTERNS].toSorted()).toEqual(names.toSorted());
    for (const name of names) expect(isOwnCookie(name)).toBe(true);
    // A name that only starts like one of them is decided by the declarations.
    for (const name of [
      "session",
      "_consentedge",
      "__Host-other",
      "consentedge_tracker_uid",
      "consentedgeXYZ",
      "__Host-consentedge-x",
    ]) {
      expect(isOwnCookie(name)).toBe(false);
      expect(cookieDecision(name, [], []).decision).toBe("unknown");
    }
  });

  test("the payload is signed: random ID, consent state, consent version", async () => {
    const visitor = newVisitorSubject();
    const token = await signVisitorCookie(state(visitor), {
      privateKey: gate.privateKey,
      kid: gateKid,
      issuer: ORIGIN,
      now: NOW,
      maxAge: YEAR_SEC,
    });
    expect(decodeJws(token).header).toEqual({
      alg: "EdDSA",
      typ: TOKEN_TYPES.visitor,
      kid: gateKid,
    });
    const verified = await verifyVisitorCookie(token, gateJwks, { now: NOW, issuer: ORIGIN });
    expect(verified.kid).toBe(gateKid);
    expect(verified.claims).toEqual({
      iss: ORIGIN,
      sub: visitor,
      st: state(visitor),
      iat: now,
      exp: now + YEAR_SEC,
    });
    expect(verified.claims.st.consentVersion).toBe(2);
    expect(token.length).toBeLessThan(3800);
  });

  test("key rotation: a cookie of a retired key verifies and names its key", async () => {
    const visitor = newVisitorSubject();
    const old = await signVisitorCookie(state(visitor), {
      privateKey: retired.privateKey,
      kid: retiredKid,
      issuer: ORIGIN,
      now: NOW,
      maxAge: YEAR_SEC,
    });
    const verified = await verifyVisitorCookie(old, gateJwks, { now: NOW, issuer: ORIGIN });
    expect(verified.kid).toBe(retiredKid);
    expect(verified.kid).not.toBe(gateKid);
    await rejects(
      verifyVisitorCookie(old, { keys: [gateJwks.keys[0] ?? {}] } as Jwks, { now: NOW }),
      "unknown_key",
    );
  });

  test("a forged, foreign, expired or mistyped cookie is refused", async () => {
    const visitor = newVisitorSubject();
    const signer = {
      privateKey: gate.privateKey,
      kid: gateKid,
      issuer: ORIGIN,
      now: NOW,
      maxAge: YEAR_SEC,
    };
    const token = await signVisitorCookie(state(visitor), signer);
    await expect(signVisitorCookie(state(visitor), { ...signer, maxAge: 0 })).rejects.toThrow(
      RangeError,
    );
    await rejects(
      verifyVisitorCookie(`${token.slice(0, -4)}AAAA`, gateJwks, { now: NOW }),
      "bad_signature",
    );
    await rejects(verifyVisitorCookie(token, appJwks, { now: NOW }), "unknown_key");
    await rejects(
      verifyVisitorCookie(token, gateJwks, { now: NOW, issuer: "https://other.example" }),
      "wrong_issuer",
    );
    await rejects(
      verifyVisitorCookie(token, gateJwks, { now: NOW + (YEAR_SEC + 60) * 1000 }),
      "expired",
    );
    await rejects(signVisitorCookie(state("person:example/1"), signer), "invalid_claims");
    const party = await signPartyCookie(state("person:example/1"), signer);
    await rejects(verifyVisitorCookie(party, gateJwks, { now: NOW }), "wrong_type");
  });

  test("the party cookie keeps the signed-in party's state for an hour", async () => {
    const signer = { privateKey: gate.privateKey, kid: gateKid, issuer: ORIGIN, now: NOW };
    const token = await signPartyCookie(state("org:example/inst_5512"), signer);
    const verified = await verifyPartyCookie(token, gateJwks, { now: NOW, issuer: ORIGIN });
    expect(verified.claims.sub).toBe("org:example/inst_5512");
    expect(verified.claims.exp - verified.claims.iat).toBe(3600);
    await rejects(signPartyCookie(state("device:x"), signer), "invalid_claims");
    expect(partySetCookie("tok", { secure: true })).toBe(
      "__Host-consentedge-party=tok; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax; Secure",
    );
    expect(partyClearCookie({ secure: false })).toBe(
      "consentedge-party=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
    );
  });
});

describe("the identity assertion (§12)", () => {
  const claims = {
    iss: "example",
    aud: ORIGIN,
    sub: "person:example/8841",
    sbj: "person:example/8841",
    auth: ["consent.manage" as const],
    exp: now + 120,
  };

  test("the app signs who the party of the request is", async () => {
    const token = await signIdentityAssertion(claims, { privateKey: app.privateKey, kid: appKid });
    expect(decodeJws(token).header.typ).toBe(TOKEN_TYPES.assertion);
    expect(await verifyIdentityAssertion(token, appJwks, { now: NOW, issuer: "example" })).toEqual(
      claims,
    );
    await rejects(verifyIdentityAssertion(token, gateJwks, { now: NOW }), "unknown_key");
    // The assertion is for one site: the middleware of another does not accept it.
    expect(await verifyIdentityAssertion(token, appJwks, { now: NOW, audience: ORIGIN })).toEqual(
      claims,
    );
    await rejects(
      verifyIdentityAssertion(token, appJwks, { now: NOW, audience: "https://other.example" }),
      "wrong_audience",
    );
    const { aud: _aud, ...without } = claims;
    expect(v.is(IdentityAssertionClaimsSchema, without)).toBe(false);
    const long = await signIdentityAssertion(
      { ...claims, exp: now + 3600 },
      { privateKey: app.privateKey, kid: appKid },
    );
    await rejects(verifyIdentityAssertion(long, appJwks, { now: NOW }), "lifetime_too_long");
  });

  test("one party: a person for itself, or a member for an organisation; no org claim", () => {
    const member = { ...claims, sbj: "org:example/inst_5512" };
    expect(v.is(IdentityAssertionClaimsSchema, member)).toBe(true);
    expect(v.is(IdentityAssertionClaimsSchema, { ...member, auth: [] })).toBe(true);
    expect(mayConsent(member)).toBe(true);
    expect(mayConsent({ auth: [] })).toBe(false);
    expect(mayConsent({ auth: ["data.request"] })).toBe(false);
    expect(
      "org" in v.parse(IdentityAssertionClaimsSchema, { ...member, org: "org:example/x" }),
    ).toBe(false);
  });

  test.each<[string, Record<string, unknown>]>([
    ["a person named by somebody else", { sbj: "person:example/1" }],
    [
      "an organisation as the actor",
      { sub: "org:example/inst_5512", sbj: "org:example/inst_5512" },
    ],
    ["a device", { sbj: "device:x" }],
    ["a party of another app", { sbj: "org:other/1" }],
    ["a scope twice", { auth: ["consent.manage", "consent.manage"] }],
    ["no expiry", { exp: undefined }],
  ])("rejects %s", (_name, change) => {
    expect(v.is(IdentityAssertionClaimsSchema, { ...claims, ...change })).toBe(false);
  });

  test("the identity path answers an assertion or null", () => {
    expect(v.is(IdentityResponseSchema, { assertion: null })).toBe(true);
    expect(v.is(IdentityResponseSchema, { assertion: "a.b.c" })).toBe(true);
    expect(v.is(IdentityResponseSchema, {})).toBe(false);
  });
});

describe("the consent header (§12)", () => {
  test("carries the party's signed state, its jurisdiction and what it is entitled to", async () => {
    const claims = {
      iss: ORIGIN,
      aud: "example",
      sub: "person:example/8841",
      st: state("person:example/8841"),
      jur: US_CA,
      ent: ["account", "performance-tracking"],
      gpc: false,
      iat: now,
      exp: now + 60,
    };
    const token = await signConsentToken(claims, { privateKey: gate.privateKey, kid: gateKid });
    expect(decodeJws(token).header.typ).toBe(TOKEN_TYPES.consent);
    expect(
      await verifyConsentToken(token, gateJwks, { now: NOW, issuer: ORIGIN, audience: "example" }),
    ).toEqual(claims);
    await rejects(
      verifyConsentToken(token, gateJwks, { now: NOW, audience: "other" }),
      "wrong_audience",
    );
    await rejects(verifyConsentToken(token, appJwks, { now: NOW }), "unknown_key");
    for (const broken of [
      { ...claims, st: state("person:example/1") },
      { ...claims, ent: ["b", "a"] },
      { ...claims, jur: { country: "Germany", region: null, rule: null, gpc: [] } },
      { ...claims, gpc: undefined },
    ]) {
      expect(v.is(ConsentTokenClaimsSchema, broken)).toBe(false);
    }
    const long = await signConsentToken(
      { ...claims, exp: now + 3600 },
      { privateKey: gate.privateKey, kid: gateKid },
    );
    await rejects(verifyConsentToken(long, gateJwks, { now: NOW }), "lifetime_too_long");
  });
});

describe("the consent receipt (§7)", () => {
  test("the middleware signs party, policy version, hashes, choices and proof together", async () => {
    const consent = { ...exampleConsent(), proof: h("7") };
    const signer = { privateKey: gate.privateKey, kid: gateKid, issuer: ORIGIN, now: NOW };
    const receipt = await signConsentReceipt(consent, signer);
    const decoded = decodeJws(receipt);
    expect(decoded.header).toEqual({ alg: "EdDSA", kid: gateKid, typ: "consentedge-receipt+jws" });
    expect(JSON.parse(new TextDecoder().decode(decoded.payload))).toEqual({
      iss: ORIGIN,
      iat: now,
      evt: await eventId(consent),
    });
    expect(
      await verifyConsentReceipt(receipt, consent, gateJwks, { issuer: ORIGIN }),
    ).toMatchObject({ iss: ORIGIN });

    for (const changed of [
      { ...consent, subject: "person:example/1", actor: "person:example/1" },
      { ...consent, version: 4 },
      { ...consent, policy: h("0") },
      { ...consent, granted: [] },
      { ...consent, proof: h("8") },
      { ...consent, offered: { ...consent.offered, newsletter: { revision: 1, block: h("0") } } },
    ]) {
      await rejects(verifyConsentReceipt(receipt, changed, gateJwks), "request_mismatch");
    }
    await rejects(verifyConsentReceipt(receipt, consent, appJwks), "unknown_key");
    await rejects(
      verifyConsentReceipt(receipt, consent, gateJwks, { issuer: "https://evil.example" }),
      "wrong_issuer",
    );
    await rejects(
      verifyConsentReceipt(`${receipt.slice(0, -4)}AAAA`, consent, gateJwks),
      "bad_signature",
    );
  });

  test("it does not expire, and it is not any other token", async () => {
    const consent = exampleConsent();
    const signer = {
      privateKey: gate.privateKey,
      kid: gateKid,
      issuer: ORIGIN,
      now: Date.UTC(2020, 0, 1),
    };
    const receipt = await signConsentReceipt(consent, signer);
    expect((await verifyConsentReceipt(receipt, consent, gateJwks)).evt).toBe(
      await eventId(consent),
    );
    const cookie = await signVisitorCookie(state("device:x"), { ...signer, maxAge: 60 });
    await rejects(verifyConsentReceipt(cookie, consent, gateJwks), "wrong_type");
    await rejects(verifyVisitorCookie(receipt, gateJwks, {}), "wrong_type");
    await expect(
      signConsentReceipt(
        {
          v: 0,
          type: "withdrawn",
          app: "example",
          subject: "device:x",
          occurredAt: at(0),
          origin: "gate",
          declarations: ["a"],
        },
        signer,
      ),
    ).rejects.toThrow(TypeError);
  });

  test("the middleware authenticates to core with its own token", async () => {
    const claims = { iss: "example", aud: "https://core.example", exp: now + 60 };
    const token = await signGateToken(claims, { privateKey: gate.privateKey, kid: gateKid });
    expect(
      await verifyGateToken(token, gateJwks, { now: NOW, audience: "https://core.example" }),
    ).toEqual(claims);
    await rejects(verifyGateToken(token, appJwks, { now: NOW }), "unknown_key");
  });
});

describe("API requests and web pages (§12)", () => {
  const kind = (method: string, headers: Record<string, string>): string =>
    clientRequestKind(method, new Headers(headers));

  test.each<[string, Record<string, string>, string]>([
    ["GET", { "Sec-Fetch-Mode": "navigate" }, "page"],
    ["POST", { "Sec-Fetch-Mode": "navigate" }, "page"],
    ["GET", { "Sec-Fetch-Mode": "cors", Accept: "text/html" }, "api"],
    ["GET", { "Sec-Fetch-Mode": "same-origin", Accept: "*/*" }, "api"],
    ["GET", { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" }, "page"],
    ["HEAD", { Accept: "application/xhtml+xml" }, "page"],
    ["GET", { Accept: "application/json, text/html;q=0" }, "api"],
    ["GET", { Accept: "*/*" }, "api"],
    ["GET", { Accept: "application/json" }, "api"],
    ["GET", {}, "api"],
    ["POST", { Accept: "text/html" }, "api"],
    ["get", { Accept: "TEXT/HTML" }, "page"],
  ])("%s %j is %s", (method, headers, expected) => {
    expect(kind(method, headers)).toBe(expected);
  });
});

describe("validation before forwarding (§12)", () => {
  const declarations: OfferedDeclaration[] = [
    {
      id: "account",
      revision: 1,
      optional: false,
      owner: "person",
      dependsOn: [],
      jurisdiction: [],
    },
    {
      id: "perf",
      revision: 1,
      optional: true,
      owner: "person",
      dependsOn: [],
      jurisdiction: ["EU"],
    },
  ];
  const decisions = (ids: string[], jurisdiction = DE, granted = false) => {
    const all = decideAll({
      declarations,
      jurisdiction,
      party: { kind: "device", grants: granted ? { perf: { state: "granted", revision: 1 } } : {} },
    });
    return [
      ...all.filter((decision) => ids.includes(decision.declaration)),
      ...ids
        .filter((id) => !all.some((decision) => decision.declaration === id))
        .map((id) => ({ declaration: id, entitled: false, reason: "declaration_not_offered" })),
    ];
  };

  test("everything entitled: forward", () => {
    expect(routeAction("api", decisions(["account"]), [])).toEqual({ action: "forward" });
    expect(routeAction("page", decisions(["account", "perf"], DE, true), ["perf"])).toEqual({
      action: "forward",
    });
    expect(routeAction("api", [], [])).toEqual({ action: "forward" });
  });

  test("missing consent: an API request is refused, a page that must ask gets the consent page", () => {
    expect(routeAction("api", decisions(["account", "perf"]), ["perf"])).toEqual({
      action: "refuse",
      declarations: ["perf"],
    });
    expect(routeAction("page", decisions(["account", "perf"]), ["perf"])).toEqual({
      action: "consent_page",
      declarations: ["perf"],
    });
  });

  test("a page is not interrupted when nothing is to be asked at this visit", () => {
    const missing = decisions(["account", "perf"]);
    expect(routeAction("page", missing, ["perf"])).toMatchObject({ action: "consent_page" });
    expect(routeAction("page", missing, [])).toEqual({ action: "forward" });
    expect(routeAction("page", missing, ["other"])).toEqual({ action: "forward" });
    expect(routeAction("api", missing, [])).toEqual({ action: "refuse", declarations: ["perf"] });
  });

  test("a party that declined or withdrew, or lacks a dependency, still gets the page", () => {
    for (const reason of ["consent_declined", "consent_withdrawn", "dependency_not_entitled"]) {
      const failing = [{ declaration: "perf", entitled: false, reason }];
      // It answered this policy version, so nothing is asked: `ask` is empty.
      expect(routeAction("page", failing, [])).toEqual({ action: "forward" });
      expect(routeAction("api", failing, [])).toEqual({ action: "refuse", declarations: ["perf"] });
    }
  });

  test("no approved version offers the permission: an API request fails, a page warns", () => {
    expect(routeAction("api", decisions(["perf", "new-feature"]), [])).toEqual({
      action: "fail",
      declarations: ["new-feature"],
    });
    expect(routeAction("page", decisions(["new-feature"]), [])).toEqual({
      action: "warn",
      declarations: ["new-feature"],
    });
  });

  test("a feature that is not available in the jurisdiction does not stop the request", () => {
    expect(routeAction("api", decisions(["account", "perf"], JP), [])).toEqual({
      action: "forward",
    });
  });

  test("the refusal and the failure are problems an API client can read", () => {
    const refusal = consentRequiredProblem(["perf", "ads"], GATE_WELL_KNOWN.consent);
    expect(refusal).toEqual({
      type: "urn:consentedge:problem:consent_required",
      title: "Consent required",
      status: 403,
      detail: "The request needs consent that has not been given.",
      declarations: ["ads", "perf"],
      consent: "/.well-known/consentedge/consent",
    });
    const failure = declarationNotOfferedProblem(["new-feature"]);
    expect(failure).toMatchObject({ status: 503, declarations: ["new-feature"] });
    expect(problemCode(failure)).toBe("declaration_not_offered");
    expect(Object.keys(NOT_OFFERED_WARNING)).toEqual(["en", "de"]);
  });
});

describe("the header of processed declarations (§12)", () => {
  test("format and parse", () => {
    expect(formatProcessed(["perf", "account", "perf"])).toBe("account, perf");
    expect(formatProcessed([])).toBe("");
    expect(() => formatProcessed(["Not An ID"])).toThrow(TypeError);
    expect(parseProcessed("perf,account , perf,,")).toEqual({
      declarations: ["account", "perf"],
      invalid: 0,
    });
    expect(parseProcessed("")).toEqual({ declarations: [], invalid: 0 });
    expect(parseProcessed("a, B, c d")).toEqual({ declarations: ["a"], invalid: 2 });
    expect(parseProcessed(null)).toBeUndefined();
    expect(parseProcessed(undefined)).toBeUndefined();
  });

  test("what the app says it processed is compared with the route map and the entitlements", () => {
    expect(compareProcessed(["account", "perf"], ["account", "perf"], ["account", "perf"])).toEqual(
      {
        unmapped: [],
        notEntitled: [],
        outsideZone: [],
      },
    );
    expect(compareProcessed(["perf", "ads", "account"], ["account", "perf"], ["account"])).toEqual({
      unmapped: ["ads"],
      notEntitled: ["ads", "perf"],
      outsideZone: [],
    });
    // A declaration that ran on a path outside its zones is named once, as that.
    expect(
      compareProcessed(
        ["account", "perf", "portal"],
        ["account", "perf", "portal"],
        ["account"],
        ["account", "perf"],
      ),
    ).toEqual({ unmapped: [], notEntitled: ["perf"], outsideZone: ["portal"] });
  });
});

describe("the consent page (§12)", () => {
  test("the button set: allow all and only required equally prominent, then allow selected", () => {
    expect(CONSENT_BUTTONS).toEqual([
      { id: "allow_all", grants: "all", prominence: "primary" },
      { id: "only_required", grants: "none", prominence: "primary" },
      { id: "allow_selected", grants: "selected", prominence: "secondary" },
    ]);
    expect(CONSENT_BUTTONS_PLACEMENT).toBe("after_policy");
    expect(CONSENT_BUTTON_LABELS.en).toEqual({
      allow_all: "Allow all",
      only_required: "Only required",
      allow_selected: "Allow selected",
      confirm: "Confirm",
    });
    expect(Object.keys(CONSENT_BUTTON_LABELS.de)).toEqual(Object.keys(CONSENT_BUTTON_LABELS.en));
  });

  test("what a press grants", () => {
    const offered = [
      { id: "perf", dependsOn: ["account"] },
      { id: "ads", dependsOn: ["perf"] },
      { id: "chat", dependsOn: [] },
    ];
    expect(consentChoices("allow_all", offered)).toEqual(["ads", "chat", "perf"]);
    expect(consentChoices("allow_all", offered, [])).toEqual(["ads", "chat", "perf"]);
    expect(consentChoices("only_required", offered, ["ads", "perf"])).toEqual([]);
    expect(consentChoices("allow_selected", offered, [])).toEqual([]);
    expect(consentChoices("allow_selected", offered, ["perf", "chat", "unknown"])).toEqual([
      "chat",
      "perf",
    ]);
    expect(consentChoices("allow_selected", offered, ["ads", "perf"])).toEqual(["ads", "perf"]);
    expect(consentChoices("allow_selected", offered, ["ads", "chat"])).toEqual(["chat"]);
  });
});

describe("the page token (§12)", () => {
  const input = {
    issuer: ORIGIN,
    surface: "consent_page" as const,
    version: 3,
    root: "sha256:" + "a".repeat(64),
    offered: ["perf", "ads"],
    now: NOW,
  };

  test("the middleware signs that it served a page, and for what", async () => {
    const signer = { privateKey: gate.privateKey, kid: gateKid };
    const token = await signPageToken(input, signer);
    expect(decodeJws(token).header.typ).toBe(TOKEN_TYPES.page);
    const claims = await verifyPageToken(token, gateJwks, { now: NOW, issuer: ORIGIN });
    expect(claims).toMatchObject({
      iss: ORIGIN,
      srf: "consent_page",
      ver: 3,
      off: ["ads", "perf"],
      at: NOW,
    });
    expect("sub" in claims).toBe(false);
    expect(claims.exp - claims.iat).toBe(PAGE_TOKEN_MAX_AGE_SEC);
    expect(claims.jti).toMatch(/^[0-9a-f]{32}$/);
    // Every page has its own ID.
    const other = await verifyPageToken(await signPageToken(input, signer), gateJwks, {
      now: NOW,
    });
    expect(other.jti).not.toBe(claims.jti);
    const bound = await signPageToken({ ...input, subject: "person:example/8841" }, signer);
    expect((await verifyPageToken(bound, gateJwks, { now: NOW })).sub).toBe("person:example/8841");
  });

  test("it is no other token, is not accepted from another signer, and runs out", async () => {
    const token = await signPageToken(input, { privateKey: gate.privateKey, kid: gateKid });
    await rejects(verifyPageToken(token, appJwks, { now: NOW }), "unknown_key");
    await rejects(
      verifyPageToken(token, gateJwks, {
        now: new Date(NOW + (PAGE_TOKEN_MAX_AGE_SEC + 120) * 1000),
      }),
      "expired",
    );
    await rejects(verifyVisitorCookie(token, gateJwks, { now: NOW }), "wrong_type");
  });

  test("a press cannot lie before the page was served", () => {
    const served = { at: 1_000_000 };
    expect(pagePressedTooEarly(served, 5000, 1_005_000)).toBe(false);
    expect(pagePressedTooEarly(served, 5000, 1_003_000)).toBe(false);
    expect(pagePressedTooEarly(served, 5000, 1_003_000 - 1)).toBe(true);
    expect(pagePressedTooEarly(served, 60_000, 1_000_100)).toBe(true);
    expect(pagePressedTooEarly(served, 0, 1_000_000)).toBe(false);
  });
});
