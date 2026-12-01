/**
 * The example app by itself, in workerd with its real local D1 database. The middleware is not
 * there: the tests sign the consent header the way it does. The app behind the real middleware
 * and the real core is tested in e2e/.
 */
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  APP_WELL_KNOWN,
  CONSENT_HEADER,
  IDENTITY_HEADER,
  importPrivateJwk,
  JWKS_PATH,
  parsePrivacyMd,
  parseProcessed,
  PROCESSED_HEADER,
  resolveJurisdiction,
  RouteMapSchema,
  signConsentToken,
  verifyIdentityAssertion,
  type Jwks,
} from "@consentedge/schema";
import * as v from "valibot";
import { beforeAll, expect, test } from "vitest";
import { build } from "../src/consentedge.build.ts";
import worker from "../src/index.ts";

const SITE = env.SITE_ORIGIN;
const VISITOR = "device:AAAAAAAAAAAAAAAAAAAAAA";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

/** Calls the app as the middleware would forward a request. */
async function call(
  path: string,
  init: RequestInit & { entitled?: string[]; subject?: string } = {},
): Promise<Response> {
  const { entitled, subject = VISITOR, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (entitled) headers.set(CONSENT_HEADER, await consentHeader(subject, entitled));
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`${SITE}${path}`, { ...rest, headers, redirect: "manual" }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

/** The consent token of the middleware for a party that is entitled to `entitled`. */
async function consentHeader(subject: string, entitled: string[]): Promise<string> {
  const jwk = JSON.parse(env.TEST_GATE_KEY) as { kid: string } & Parameters<
    typeof importPrivateJwk
  >[0];
  const iat = Math.floor(Date.now() / 1000);
  return signConsentToken(
    {
      iss: SITE,
      aud: build.app,
      sub: subject,
      st: {
        subject,
        policyVersion: 1,
        consentVersion: 1,
        answered: null,
        presented: [],
        grants: {},
      },
      jur: resolveJurisdiction({ country: "DE" }),
      ent: ["account", ...entitled].toSorted(),
      gpc: false,
      iat,
      exp: iat + 120,
    },
    { privateKey: await importPrivateJwk(jwk), kid: jwk.kid },
  );
}

const processed = (response: Response) =>
  parseProcessed(response.headers.get(PROCESSED_HEADER))?.declarations;

test("the app serves its PRIVACY.md and its route map to the middleware", async () => {
  const privacy = await call(APP_WELL_KNOWN.privacy);
  expect(privacy.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  const parsed = parsePrivacyMd(await privacy.text());
  if (!parsed.ok) throw new Error("PRIVACY.md does not parse");
  expect(parsed.policy.declarations.map((declaration) => declaration.id)).toEqual([
    "account",
    "preferences",
    "analytics",
    "recommendations",
    "loyalty",
    "team",
    "orders",
    "order-updates",
  ]);

  const map = v.parse(RouteMapSchema, await (await call(APP_WELL_KNOWN.routeMap)).json());
  const route = (method: string, path: string) =>
    map.routes.find((entry) => entry.method === method && entry.path === path);
  // Every route lists `account`: the session is read on every request, and it is kept under
  // that declaration (the `identity` option).
  expect(route("GET", "/")).toMatchObject({ kind: "page", declarations: ["account"] });
  expect(route("POST", "/api/views")?.declarations).toEqual(["account", "analytics"]);
  expect(route("GET", "/api/recommendations")?.declarations).toEqual([
    "account",
    "analytics",
    "recommendations",
  ]);
  // A handler that reads no input but writes under a declaration belongs to it.
  expect(route("POST", "/api/loyalty")?.declarations).toEqual(["account", "loyalty"]);

  // The account area is a zone: its declarations are on its routes and on no other.
  expect(route("GET", "/account")).toMatchObject({
    kind: "page",
    declarations: ["account", "orders"],
  });
  expect(route("POST", "/account/api/updates")?.declarations).toEqual(["account", "order-updates"]);
  const zoned = map.routes.filter((entry) =>
    entry.declarations.some((id) => id === "orders" || id === "order-updates"),
  );
  expect(zoned.every((entry) => entry.path.startsWith("/account"))).toBe(true);

  expect(await (await call(APP_WELL_KNOWN.identity)).json()).toEqual({ assertion: null });
});

test("the home page carries a script per declaration and processes only the account", async () => {
  const response = await call("/", { entitled: [] });
  expect(response.status).toBe(200);
  // It shows who is signed in: the customer number is data of `account`, and the page says so.
  expect(processed(response)).toEqual(["account"]);
  const html = await response.text();
  expect(html).toContain('<script data-consentedge-declaration="preferences">');
  expect(html).toContain('<script src="/assets/stats.js">');
  expect(html).toContain("cdn.undeclared.example");
  expect(html).not.toContain('id="suggestions"');
  expect(response.headers.get("set-cookie")).toContain("legacy_tracker=");

  // The consent query leaves a feature out, or puts it in, up front.
  const allowed = await call("/", { entitled: ["analytics", "recommendations"] });
  expect(await allowed.text()).toContain('id="suggestions"');
});

test("declaration code runs with consent and is refused without", async () => {
  const body = JSON.stringify({ path: "/products/tea" });
  const headers = { "content-type": "application/json", cookie: "_stats_id=b1" };

  const refused = await call("/api/views", { method: "POST", body, headers, entitled: [] });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({
    declarations: ["analytics"],
    reason: "consent_missing",
  });
  expect(processed(refused)).toEqual([]);

  const counted = await call("/api/views", {
    method: "POST",
    body,
    headers,
    entitled: ["analytics"],
  });
  expect(counted.status).toBe(200);
  expect(await counted.json()).toEqual({ path: "/products/tea", known: true });
  expect(processed(counted)).toEqual(["account", "analytics"]);
});

test("the decorated method needs its own declaration and the one it depends on", async () => {
  const path = "/api/recommendations?seen=/products/tea";
  const without = await call(path, { entitled: ["analytics"] });
  expect(without.status).toBe(403);
  expect(await without.json()).toMatchObject({ declarations: ["recommendations"] });

  const picks = await call(path, { entitled: ["analytics", "recommendations"] });
  expect(await picks.json()).toEqual(["Teapot", "Two cups"]);
  expect(processed(picks)).toEqual(["analytics", "recommendations"]);
});

test("a body that does not fit is a problem without the value", async () => {
  const response = await call("/api/views", {
    method: "POST",
    body: JSON.stringify({ path: "not a path <script>" }),
    headers: { "content-type": "application/json" },
    entitled: ["analytics"],
  });
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("not a path");
});

test("signing in starts a session and tells the middleware who it is for", async () => {
  const response = await call("/session", {
    method: "POST",
    body: new URLSearchParams({ user: "c-1001", organisation: "" }),
    entitled: [],
  });
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(
    /^session=[0-9a-f-]{36}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/,
  );
  const session = cookie.split(";")[0] ?? "";

  // The identity assertion verifies against the app's published keys.
  const jwks = (await (await call(JWKS_PATH)).json()) as Jwks;
  const claims = await verifyIdentityAssertion(response.headers.get(IDENTITY_HEADER) ?? "", jwks, {
    issuer: build.app,
  });
  expect(claims).toMatchObject({
    sub: "person:example/c-1001",
    sbj: "person:example/c-1001",
    auth: ["consent.manage", "data.request"],
  });

  // Later requests are for that person, and the middleware can ask who it is.
  const me = await call("/api/me", { headers: { cookie: session } });
  expect(await me.json()).toMatchObject({ user: "c-1001", organisation: null });
  const identity = (await (
    await call(APP_WELL_KNOWN.identity, { headers: { cookie: session } })
  ).json()) as { assertion: string };
  expect(
    await verifyIdentityAssertion(identity.assertion, jwks, { issuer: build.app }),
  ).toMatchObject({ sbj: "person:example/c-1001" });

  // Signing out ends the session and says that nobody is signed in.
  const out = await call("/session/end", { method: "POST", headers: { cookie: session } });
  expect(out.status).toBe(303);
  expect(out.headers.get(IDENTITY_HEADER)).toBe("none");
  expect(await (await call("/api/me", { headers: { cookie: session } })).json()).toMatchObject({
    user: null,
  });
});

test("a member acts for the organisation without authority; a representative with it", async () => {
  const jwks = (await (await call(JWKS_PATH)).json()) as Jwks;
  const signIn = async (fields: Record<string, string>) => {
    const response = await call("/session", {
      method: "POST",
      body: new URLSearchParams(fields),
      entitled: [],
    });
    return verifyIdentityAssertion(response.headers.get(IDENTITY_HEADER) ?? "", jwks, {
      issuer: build.app,
    });
  };
  expect(await signIn({ user: "c-2001", organisation: "o-77" })).toMatchObject({
    sub: "person:example/c-2001",
    sbj: "org:example/o-77",
    auth: [],
  });
  expect(
    await signIn({ user: "c-2002", organisation: "o-77", representative: "yes" }),
  ).toMatchObject({ sbj: "org:example/o-77", auth: ["consent.manage"] });
});

test("the account area keeps orders, and a holding for each recipient of the order updates", async () => {
  const customer = "person:example/c-4001";
  const signedIn = await call("/session", {
    method: "POST",
    body: new URLSearchParams({ user: "c-4001", organisation: "" }),
    entitled: [],
  });
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const json = { "content-type": "application/json", cookie };

  // `orders` is required for the account area. The middleware lists it as entitled once it
  // was presented; before that the app refuses as the middleware would.
  const early = await call("/account/api/orders", {
    method: "POST",
    body: JSON.stringify({ item: "Teapot" }),
    headers: json,
    entitled: [],
    subject: customer,
  });
  expect(early.status).toBe(403);
  expect(await early.json()).toMatchObject({ declarations: ["orders"] });

  const ordered = await call("/account/api/orders", {
    method: "POST",
    body: JSON.stringify({ item: "Teapot" }),
    headers: json,
    entitled: ["orders"],
    subject: customer,
  });
  expect(await ordered.json()).toEqual({ ordered: true });
  const page = await call("/account", {
    headers: { cookie },
    entitled: ["orders"],
    subject: customer,
  });
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(await page.text()).toContain("<li>Teapot</li>");
  expect(processed(page)).toEqual(["account", "orders"]);

  // The order updates need consent. With it the customer number goes to the two recipients,
  // and the app keeps where it went: the host and the reference, never the value sent.
  const refused = await call("/account/api/updates", {
    method: "POST",
    headers: json,
    entitled: ["orders"],
    subject: customer,
  });
  expect(refused.status).toBe(403);
  const sent = await call("/account/api/updates", {
    method: "POST",
    headers: json,
    entitled: ["order-updates", "orders"],
    subject: customer,
  });
  expect(await sent.json()).toEqual({ updates: true });
  const { results } = await env.DB.prepare(
    "SELECT declaration, target_kind, target_name, ref FROM consentedge_holdings WHERE subject = ? ORDER BY declaration, target_name",
  )
    .bind(customer)
    .all();
  expect(results).toContainEqual({
    declaration: "order-updates",
    target_kind: "host",
    target_name: "mail.example.net",
    ref: "c-4001",
  });
  expect(results).toContainEqual({
    declaration: "order-updates",
    target_kind: "host",
    target_name: "parcels.example.net",
    ref: "c-4001",
  });
  expect(results).toContainEqual({
    declaration: "orders",
    target_kind: "store",
    target_name: "d1:DB.orders",
    ref: "c-4001",
  });
});
