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

test("the switch is only for what this party could consent to and has not allowed", async () => {
  const jar = new Jar();
  // A declaration the visitor cannot consent to is not offered this way: the page is the plain
  // consent page, with what the signal leaves.
  const options = { cf: CALIFORNIA, headers: GPC };
  const other = await view(`${CONSENT}?switch=team-reports`, { ...options, jar });
  expect(pageData(other).echo.offered).toEqual(["newsletter"]);
  // Neither is a declaration that does not exist.
  const unknown = await view(`${CONSENT}?switch=nothing`, { cf: CALIFORNIA, jar });
  expect(pageData(unknown).echo.offered).toHaveLength(4);
  // A post that says the page showed one declaration it could not have shown is refused.
  const forged = await choose(jar, "allow_all", {
    cf: CALIFORNIA,
    change: (body) => {
      body["offered"] = ["team-reports"];
      body["presented"] = ["team-reports"];
    },
  });
  expect(forged.status).toBe(409);
  // What is allowed already needs no switch: the page has nothing to show.
  await choose(jar, "allow_all", { cf: CALIFORNIA });
  const allowed = await view(`${CONSENT}?switch=newsletter`, { cf: CALIFORNIA, jar });
  expect(allowed.status).toBe(302);
});

test("what a visitor declined is not asked again, and the visitor can allow it later", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  expect((await view("/stats", { jar })).status).not.toBe(302);
  expect((await api("/api/stats", { jar })).status).toBe(403);
  // The policy page has a control for each declined declaration.
  const policy = await view("/.well-known/consentedge/policy", { jar });
  const controls = [...policy.text.matchAll(/data-switch="([^"]+)"[^>]*>([^<]*)</g)];
  expect(controls.map((match) => match[1]).toSorted()).toEqual([
    "heatmaps",
    "newsletter",
    "performance-tracking",
  ]);
  expect(new Set(controls.map((match) => match[2]))).toEqual(new Set(["Allow"]));
  const target = `${CONSENT}?return=%2F.well-known%2Fconsentedge%2Fpolicy&switch=performance-tracking`;
  const page = await view(target, { jar });
  // The page shows that declaration and no other: the visitor has read the policy before.
  expect(pageData(page).echo).toMatchObject({
    offered: ["performance-tracking"],
    presented: ["performance-tracking"],
  });
  expect(page.text).toContain("We measure which pages are used.");
  expect(page.text).not.toContain("We send you our newsletter.");
  expect((await choose(jar, "allow_all", { page: target })).status).toBe(200);
  expect((await api("/api/stats", { jar })).status).toBe(200);
});

test("when the signal goes, what is left changes, and the visitor is asked for it", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all", { cf: CALIFORNIA, headers: GPC });
  const asked = await view("/", { cf: CALIFORNIA, jar });
  expect(asked.status).toBe(302);
  const page = await view(CONSENT, { cf: CALIFORNIA, jar });
  // What the visitor answered while the signal was set is not asked again.
  expect(pageData(page).echo.offered).toEqual(["heatmaps", "local-offers", "performance-tracking"]);
  expect(pageData(page).echo.presented).toEqual(pageData(page).echo.offered);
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

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_SECONDS = 24 * 60 * 60;
/** Everything the test policy offers a visitor on the site's pages outside the portal. */
const EVERYWHERE = ["heatmaps", "newsletter", "performance-tracking"];

/**
 * A browser with a visitor cookie as the middleware would have set it at `issuedAt` on a site
 * whose validity is `validityDays`: the cookie lasts that long from the visitor's answer.
 */
async function cookieWith(
  state: ConsentState,
  issuedAt = Date.now(),
  validityDays = 365,
): Promise<Jar> {
  const keys = await loadKeys(env);
  const jar = new Jar();
  jar.cookies.set(
    "__Host-consentedge",
    await signVisitorCookie(state, {
      ...keys.signer,
      issuer: SITE,
      now: issuedAt,
      maxAge: validityDays * DAY_SECONDS,
    }),
  );
  return jar;
}

test("after the validity has run out the visitor is asked again at the next visit", async () => {
  const day = DAY_MS;
  const given = toTimestamp(Date.now() - 366 * day);
  const state: ConsentState = {
    subject: "device:expired-visitor",
    policyVersion: 1,
    consentVersion: 1,
    answered: { version: 1, at: given },
    presented: EVERYWHERE,
    grants: {
      "performance-tracking": { state: "granted", revision: 2, since: given },
      heatmaps: { state: "granted", revision: 1, since: given },
      newsletter: { state: "granted", revision: 1, since: given },
    },
  };
  // The cookie was set while the site's validity was two years; a year is in force now. The
  // cookie lasts as long as the consent in it, so it has ended: the middleware removes it.
  const TWO_YEARS = 730;
  const expired = await cookieWith(state, Date.now() - 366 * day, TWO_YEARS);
  const asked = await view("/", { jar: expired });
  expect(asked.status).toBe(302);
  expect(asked.setCookies.some((cookie) => /^__Host-consentedge=;.*Max-Age=0/.test(cookie))).toBe(
    true,
  );
  expect(expired.cookies.has("__Host-consentedge")).toBe(false);
  const again = await cookieWith(state, Date.now() - 366 * day, TWO_YEARS);
  expect((await api("/api/stats", { jar: again })).status).toBe(403);

  // The validity is per site: with a longer one the same consent still stands.
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  // It is set in core's dashboard, and the middleware reads it from core.
  await core({ settings: { validity: "P2Y" } });
  await age();
  await view("/", { jar: new Jar() });
  const standing = await cookieWith(state, Date.now() - 366 * day, TWO_YEARS);
  expect((await view("/", { jar: standing })).status).toBe(200);
  expect((await api("/api/stats", { jar: standing })).status).toBe(200);
});

test("a grant for another revision of a declaration is asked for again", async () => {
  const now = toTimestamp(Date.now());
  const jar = await cookieWith({
    subject: "device:outdated-visitor",
    policyVersion: 1,
    consentVersion: 1,
    answered: { version: 1, at: now },
    presented: EVERYWHERE,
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
