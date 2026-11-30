import { signVisitorCookie, toTimestamp, type ConsentState } from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { loadKeys } from "../src/keys.ts";
import { PRIVACY_MD_V2, VARIABLES } from "./support/fixtures.ts";
import {
  age,
  forwardedClaims,
  api,
  choose,
  consentsOf,
  core,
  Jar,
  jsonPage,
  origin,
  pageData,
  setUp,
  SITE,
  view,
  visitorOf,
} from "./support/harness.ts";

const CONSENT = "/.well-known/consentedge/consent";
const CALIFORNIA = { country: "US", regionCode: "CA" };
const GPC = { "sec-gpc": "1" };

beforeEach(async () => {
  await setUp();
});

test("with Global Privacy Control the refused categories are not offered", async () => {
  const page = await view(CONSENT, { cf: CALIFORNIA, headers: GPC });
  expect(page.status).toBe(200);
  // Measurement and marketing are refused in California: only the newsletter is left to ask.
  expect(pageData(page).echo.offered).toEqual(["newsletter"]);
  expect(page.text).toContain("refused by your browser&#39;s Global Privacy Control signal");
  expect([...page.text.matchAll(/type="checkbox"/g)]).toHaveLength(1);
  // Without the signal the same visitor is offered everything that applies in California.
  const without = await view(CONSENT, { cf: CALIFORNIA });
  expect(pageData(without).echo.offered).toEqual([
    "heatmaps",
    "local-offers",
    "newsletter",
    "performance-tracking",
  ]);
  expect(without.text).toContain("California residents can also opt out");
});

test("the signal does not refuse anything where no rule says so", async () => {
  const page = await view(CONSENT, { cf: { country: "DE" }, headers: GPC });
  expect(pageData(page).echo.offered).toEqual(["heatmaps", "newsletter", "performance-tracking"]);
});

test("a visitor with the signal is asked for what is left, once, and the record says so", async () => {
  const jar = new Jar();
  const options = { cf: CALIFORNIA, headers: GPC };
  expect((await view("/", { ...options, jar })).status).toBe(302);
  await choose(jar, "allow_all", options);
  const { consents } = await consentsOf(visitorOf(jar));
  expect(consents[0]).toMatchObject({
    granted: ["newsletter"],
    context: { region: "US-CA", gpc: true },
  });
  expect(Object.keys(consents[0]?.offered ?? {})).toEqual(["newsletter"]);
  // Asked once: not again for the same policy version, with the signal still set.
  expect((await view("/", { ...options, jar })).status).toBe(200);
  // What the signal refuses stays refused: the API request is refused, the page is forwarded.
  await origin({ pages: { "/stats": jsonPage({}, ""), "/api/stats": jsonPage({}, "") } });
  expect((await api("/api/stats", { ...options, jar })).status).toBe(403);
  expect((await view("/stats", { ...options, jar })).status).toBe(200);
});

test("a visitor can switch on a declaration the signal refuses, on the site, with a proof", async () => {
  const jar = new Jar();
  const options = { cf: CALIFORNIA, headers: GPC };
  await choose(jar, "allow_all", options);
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  expect((await api("/api/stats", { ...options, jar })).status).toBe(403);

  // The policy page offers the control for what the signal refuses, and for nothing else.
  const policy = await view("/.well-known/consentedge/policy", { ...options, jar });
  const controls = [...policy.text.matchAll(/data-switch="([^"]+)"/g)].map((match) => match[1]);
  expect(controls.toSorted()).toEqual(["heatmaps", "local-offers", "performance-tracking"]);
  const href = /data-switch="performance-tracking" href="([^"]+)"/.exec(policy.text)?.[1] ?? "";
  const target = href.replaceAll("&amp;", "&");
  expect(target).toBe(
    `${CONSENT}?return=%2F.well-known%2Fconsentedge%2Fpolicy&switch=performance-tracking`,
  );

  // The consent page then offers exactly that declaration.
  const page = await view(target, { ...options, jar });
  expect(pageData(page).echo.offered).toEqual(["performance-tracking"]);
  expect([...page.text.matchAll(/type="checkbox"/g)]).toHaveLength(1);
  expect((await choose(jar, "allow_all", { ...options, page: target })).status).toBe(200);
  const { consents } = await consentsOf(visitorOf(jar), 2);
  expect(consents[1]).toMatchObject({
    granted: ["performance-tracking"],
    // The record says the signal was set: that is what spares the declaration from it.
    context: { region: "US-CA", gpc: true },
  });
  expect(Object.keys(consents[1]?.offered ?? {})).toEqual(["performance-tracking"]);
  // It is entitled now, with the signal still set. The earlier choice stands.
  expect((await api("/api/stats", { ...options, jar })).status).toBe(200);
  expect(await forwardedClaims("/api/stats")).toMatchObject({
    ent: ["account", "consentedge", "newsletter", "performance-tracking"],
  });
  // The automatic prompt still leaves out what the signal refuses.
  expect((await view("/", { ...options, jar })).status).toBe(200);
});

test("the switch is only for what the signal refuses for this party", async () => {
  const jar = new Jar();
  // Without the signal nothing is refused: the page is the plain consent page.
  const plain = await view(`${CONSENT}?switch=performance-tracking`, { cf: CALIFORNIA, jar });
  expect(pageData(plain).echo.offered).toHaveLength(4);
  // A declaration the visitor cannot consent to is not offered this way either.
  const options = { cf: CALIFORNIA, headers: GPC };
  const other = await view(`${CONSENT}?switch=team-reports`, { ...options, jar });
  expect(pageData(other).echo.offered).toEqual(["newsletter"]);
  // A post that offers one declaration the page could not have shown is refused.
  const forged = await choose(jar, "allow_all", {
    cf: CALIFORNIA,
    change: (body) => {
      body["offered"] = ["performance-tracking"];
    },
  });
  expect(forged.status).toBe(409);
});

test("when the signal goes, what is left changes, and the visitor is asked for it", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all", { cf: CALIFORNIA, headers: GPC });
  const asked = await view("/", { cf: CALIFORNIA, jar });
  expect(asked.status).toBe(302);
  const page = await view(CONSENT, { cf: CALIFORNIA, jar });
  expect(pageData(page).echo.offered).toEqual([
    "heatmaps",
    "local-offers",
    "newsletter",
    "performance-tracking",
  ]);
});

test("where the signal refuses everything optional, nobody is asked", async () => {
  const onlyMarketing = (await import("./support/fixtures.ts")).PRIVACY_MD.replace(
    /category: functionality/g,
    "category: marketing",
  );
  await core({ reset: true, policy: { content: onlyMarketing, variables: VARIABLES } });
  const page = await view("/", { cf: CALIFORNIA, headers: GPC });
  expect(page.status).toBe(200);
  // The consent page itself has nothing to show and sends the visitor back.
  const consent = await view(`${CONSENT}?return=%2Fstats`, { cf: CALIFORNIA, headers: GPC });
  expect(consent.status).toBe(302);
  expect(consent.headers.get("location")).toBe("/stats");
});

async function cookieWith(state: ConsentState, issuedAt = Date.now()): Promise<Jar> {
  const keys = await loadKeys(env);
  const jar = new Jar();
  jar.cookies.set(
    "__Host-consentedge",
    await signVisitorCookie(state, { ...keys.signer, issuer: SITE, now: issuedAt }),
  );
  return jar;
}

test("after the validity has run out the visitor is asked again at the next visit", async () => {
  const day = 24 * 60 * 60 * 1000;
  const given = toTimestamp(Date.now() - 366 * day);
  const state: ConsentState = {
    subject: "device:expired-visitor",
    policyVersion: 1,
    consentVersion: 1,
    answered: { version: 1, at: given },
    grants: {
      "performance-tracking": { state: "granted", revision: 2, since: given },
      heatmaps: { state: "granted", revision: 1, since: given },
      newsletter: { state: "granted", revision: 1, since: given },
    },
  };
  const expired = await cookieWith(state, Date.now() - 366 * day);
  expect((await view("/", { jar: expired })).status).toBe(302);
  expect((await api("/api/stats", { jar: expired })).status).toBe(403);

  // The validity is per site: with a longer one the same consent still stands.
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  // It is set in core's dashboard, and the middleware reads it from core.
  await core({ settings: { validity: "P2Y" } });
  await age();
  await view("/", { jar: new Jar() });
  expect((await view("/", { jar: expired })).status).toBe(200);
  expect((await api("/api/stats", { jar: expired })).status).toBe(200);
});

test("a grant for another revision of a declaration is asked for again", async () => {
  const now = toTimestamp(Date.now());
  const jar = await cookieWith({
    subject: "device:outdated-visitor",
    policyVersion: 1,
    consentVersion: 1,
    answered: { version: 1, at: now },
    grants: {
      "performance-tracking": { state: "granted", revision: 1, since: now },
      heatmaps: { state: "declined" },
      newsletter: { state: "declined" },
    },
  });
  expect((await view("/", { jar })).status).toBe(302);
  expect((await api("/api/stats", { jar })).status).toBe(403);
});

test("a new policy version in force asks again, whatever was answered before", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  expect((await view("/", { jar })).status).toBe(200);

  await core({ policy: { content: PRIVACY_MD_V2, variables: VARIABLES } });
  // The page view that follows still decides with the version it holds, and refreshes it after
  // the response: no page view waits for core.
  await age();
  expect((await view("/", { jar })).status).toBe(200);
  const asked = await view("/", { jar });
  expect(asked.status).toBe(302);
  const page = await view(CONSENT, { jar });
  expect(pageData(page).echo.version).toBe(2);
  expect(pageData(page).echo.offered).toContain("surveys");
  expect(page.text).toContain("Version 2");
});

test("a visitor is never asked twice for the same policy version", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  for (let visit = 0; visit < 3; visit += 1) {
    expect((await view("/", { jar })).status).toBe(200);
  }
});

test("a cookie that does not verify is ignored: the visitor is new", async () => {
  const jar = new Jar();
  jar.cookies.set("__Host-consentedge", "not.a.token");
  expect((await view("/", { jar })).status).toBe(302);
});
