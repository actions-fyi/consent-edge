import { toTimestamp } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import {
  age,
  api,
  call,
  choose,
  consentsOf,
  core,
  grantedState,
  Jar,
  jarWith,
  jsonPage,
  origin,
  pageData,
  setUp,
  view,
  visitorOf,
} from "./support/harness.ts";

const CONSENT = "/.well-known/consentedge/consent";
const POLICY = "/.well-known/consentedge/policy";
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_SECONDS = 24 * 60 * 60;
const YEAR_SECONDS = 365 * DAY_SECONDS;
const ALL = { "performance-tracking": 2, heatmaps: 1, newsletter: 1 };

beforeEach(async () => {
  await setUp();
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
});

const daysAgo = (days: number) => toTimestamp(Date.now() - days * DAY_MS);

/** The `Max-Age` of the visitor cookie a response sets, in seconds. */
function visitorMaxAge(setCookies: readonly string[]): number | undefined {
  const cookie = setCookies.find((value) => value.startsWith("__Host-consentedge="));
  // The attribute as the middleware writes it, e.g. "Max-Age=31536000". Not "Max-Age=abc".
  const seconds = /; Max-Age=(\d+)/.exec(cookie ?? "")?.[1];
  return seconds === undefined ? undefined : Number(seconds);
}

test("from the validity less the lead on the visitor is asked again, and the old consent still counts", async () => {
  // Twelve months of validity and 90 days of lead: a consent is due again from day 275.
  const jar = await jarWith(grantedState("device:due-visitor", daysAgo(300), ALL));
  // Until the visitor answers, the consent counts.
  expect((await api("/api/stats", { jar })).status).toBe(200);
  const asked = await view("/", { jar });
  expect(asked.status).toBe(302);
  expect(asked.headers.get("location")).toBe(`${CONSENT}?return=%2F`);
  expect((await api("/api/stats", { jar })).status).toBe(200);

  // The page offers what is due, and shows nothing else of the policy's declarations.
  const page = await view(`${CONSENT}?return=%2F`, { jar });
  expect(pageData(page).echo.offered).toEqual(["heatmaps", "newsletter", "performance-tracking"]);
  expect(page.text).not.toContain("We keep your email address to sign you in.");

  // The answer is a new consent record of the same party, and starts a new validity.
  const chosen = await choose(jar, "allow_all");
  expect(chosen.status).toBe(200);
  expect(visitorOf(jar)).toBe("device:due-visitor");
  expect(visitorMaxAge(chosen.setCookies)).toBe(YEAR_SECONDS);
  const { consents } = await consentsOf("device:due-visitor");
  expect(consents[0]?.granted).toEqual(["heatmaps", "newsletter", "performance-tracking"]);
  expect((await view("/", { jar })).status).toBe(200);
  expect((await api("/api/stats", { jar })).status).toBe(200);
});

test("before the lead begins nobody is asked again", async () => {
  const jar = await jarWith(grantedState("device:early-visitor", daysAgo(200), ALL));
  expect((await view("/", { jar })).status).toBe(200);
});

test("the lead is a setting of the site, read from core", async () => {
  await core({ settings: { askAgainLead: "P10D" } });
  // The settings are fetched with the first request.
  await view("/", { jar: new Jar() });
  const early = await jarWith(grantedState("device:short-lead", daysAgo(300), ALL));
  expect((await view("/", { jar: early })).status).toBe(200);
  const due = await jarWith(grantedState("device:short-lead-due", daysAgo(360), ALL));
  expect((await view("/", { jar: due })).status).toBe(302);
  expect((await api("/api/stats", { jar: due })).status).toBe(200);

  // A longer lead asks earlier. The middleware sees the change when its cache is refreshed.
  await core({ settings: { askAgainLead: "P200D" } });
  await age();
  await view("/", { jar: new Jar() });
  const sooner = await jarWith(grantedState("device:long-lead", daysAgo(200), ALL));
  expect((await view("/", { jar: sooner })).status).toBe(302);
});

test("the visitor cookie lasts as long as the validity, counted from the last consent", async () => {
  const jar = new Jar();
  const chosen = await choose(jar, "allow_all");
  expect(visitorMaxAge(chosen.setCookies)).toBe(YEAR_SECONDS);

  // Another validity of the site gives another lifetime.
  const THIRTY_DAYS = 30;
  await core({ settings: { validity: "P30D", askAgainLead: "P5D" } });
  await age();
  await view("/", { jar: new Jar() });
  const short = await choose(new Jar(), "allow_all");
  expect(visitorMaxAge(short.setCookies)).toBe(THIRTY_DAYS * DAY_SECONDS);
});

test("writing the cookie again for a withdrawal does not extend it", async () => {
  const GIVEN_DAYS_AGO = 100;
  const jar = await jarWith(grantedState("device:withdraws", daysAgo(GIVEN_DAYS_AGO), ALL));
  const withdrawn = await call(POLICY, {
    jar,
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "same-origin",
    },
    body: new URLSearchParams({ action: "withdraw", declaration: "newsletter" }).toString(),
  });
  expect(withdrawn.status).toBe(303);
  const left = visitorMaxAge(withdrawn.setCookies) ?? 0;
  // What is left of the year since the consent, to the minute.
  const expected = (365 - GIVEN_DAYS_AGO) * DAY_SECONDS;
  expect(left).toBeLessThanOrEqual(expected);
  expect(left).toBeGreaterThan(expected - 60);
});
