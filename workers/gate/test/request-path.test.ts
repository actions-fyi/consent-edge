import { CONSENT_HEADER, problemCode, verifyConsentToken, type Problem } from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { loadKeys } from "../src/keys.ts";
import {
  api,
  call,
  choose,
  coreState,
  html,
  Jar,
  jsonPage,
  origin,
  originSeen,
  originSeenAll,
  setUp,
  SITE,
  until,
  view,
} from "./support/harness.ts";

beforeEach(async () => {
  await setUp();
});

test("a first page view is interrupted with the consent page, and nothing is forwarded", async () => {
  const answer = await view("/?a=1");
  expect(answer.status).toBe(302);
  expect(answer.headers.get("location")).toBe(
    "/.well-known/consentedge/consent?return=%2F%3Fa%3D1",
  );
  expect(answer.setCookies).toEqual([]);
  expect(await originSeen()).toEqual([]);
});

test("an API request without consent for its route is refused with a problem", async () => {
  await origin({ pages: { "/api/stats": jsonPage({ views: 1 }, "performance-tracking") } });
  const answer = await api("/api/stats");
  expect(answer.status).toBe(403);
  expect(answer.headers.get("content-type")).toBe("application/problem+json");
  const body = answer.json<Problem & { declarations: string[]; consent: string }>();
  expect(problemCode(body)).toBe("consent_required");
  expect(body.declarations).toEqual(["performance-tracking"]);
  expect(body.consent).toBe("/.well-known/consentedge/consent");
  expect(await originSeen()).toEqual([]);
});

test("an API request whose route needs only required declarations is forwarded", async () => {
  await origin({ pages: { "/api/items/7": jsonPage({ id: 7 }, "account") } });
  const answer = await api("/api/items/7");
  expect(answer.status).toBe(200);
  expect(answer.json()).toEqual({ id: 7 });
});

test("a permission no approved version offers: an API request fails, a page warns", async () => {
  await origin({
    pages: { "/api/beta": jsonPage({}, ""), "/beta": html("<h1>Beta</h1>", "") },
  });
  const failed = await api("/api/beta");
  expect(failed.status).toBe(503);
  const body = failed.json<Problem & { declarations: string[] }>();
  expect(problemCode(body)).toBe("declaration_not_offered");
  expect(body.declarations).toEqual(["beta"]);

  // A visitor who has answered is not asked again: the page is forwarded and warns.
  const jar = new Jar();
  await choose(jar, "only_required");
  const page = await view("/beta", { jar });
  expect(page.status).toBe(200);
  expect(page.text).toContain("Part of this page is not available yet");
  expect(page.text).toContain("<h1>Beta</h1>");
  const drift = await until(async () => {
    const reports = (await coreState()).drift;
    return reports.length >= 2 && reports;
  }, "drift reports");
  expect(
    drift.map((report) => [report.kind, report.method, report.path, report.declarations]),
  ).toEqual(
    expect.arrayContaining([
      ["declaration_not_offered", "GET", "/api/beta", ["beta"]],
      ["declaration_not_offered", "GET", "/beta", ["beta"]],
    ]),
  );
});

test("a declaration that does not apply in the jurisdiction does not stop the request", async () => {
  await origin({ pages: { "/api/offers": jsonPage({ offers: [] }, "") } });
  const answer = await api("/api/offers", { cf: { country: "DE" } });
  expect(answer.status).toBe(200);
  const california = await api("/api/offers", { cf: { country: "US", regionCode: "CA" } });
  expect(california.status).toBe(403);
});

test("a client's consent header never reaches the app, and nobody gets no header", async () => {
  await origin({ pages: { "/api/items/7": jsonPage({}, "account") } });
  await api("/api/items/7", { headers: { [CONSENT_HEADER]: "forged" } });
  const [seen] = await originSeen();
  expect(seen?.headers[CONSENT_HEADER.toLowerCase()]).toBeUndefined();
  expect(seen?.headers["x-forwarded-host"]).toBe("site.test");
});

test("undeclared and unconsented cookies are stripped from the forwarded request", async () => {
  await origin({ pages: { "/api/items/7": jsonPage({}, "account") } });
  await api("/api/items/7", {
    headers: { cookie: "session=s1; _perf_id=9; tracker=x; theme=dark; consentedge-party=junk" },
  });
  const [seen] = await originSeen();
  // `session` and `theme` belong to a required declaration. `_perf_id` needs consent, `tracker`
  // is declared nowhere, and the middleware's own cookies stay between it and the browser.
  expect(seen?.headers["cookie"]).toBe("session=s1; theme=dark");
});

test("the consent token of a forwarded request verifies against the middleware's key set", async () => {
  // Covered with a visitor in consent.test.ts; here: the key set is the published one.
  const keys = await loadKeys(env);
  const published = await call("/.well-known/consentedge/gate-jwks.json");
  expect(published.json()).toEqual(keys.jwks);
  await expect(verifyConsentToken("a.b.c", keys.jwks, { issuer: SITE })).rejects.toThrow(Error);
});

test("a path under the reserved prefix that nobody serves is not forwarded", async () => {
  const answer = await call("/.well-known/consentedge/nothing");
  expect(answer.status).toBe(404);
  expect(await originSeen()).toEqual([]);
});

test("without its configuration the middleware forwards nothing", async () => {
  const answer = await view("/", { vars: { APP: "" } });
  expect(answer.status).toBe(500);
  expect(answer.json<Problem>().detail).toContain("APP");
  expect(await originSeen()).toEqual([]);
});

test("an escaped spelling of a path is validated as the path it names, and forwarded as that", async () => {
  await origin({ pages: { "/api/stats": jsonPage({ views: 1 }, "performance-tracking") } });
  for (const path of ["/api/%73tats", "/%61pi/stats/"]) {
    const answer = await api(path);
    expect(answer.status, path).toBe(403);
    expect(problemCode(answer.json<Problem>()), path).toBe("consent_required");
  }
  expect(await originSeen()).toEqual([]);

  const jar = new Jar();
  await choose(jar, "allow_all");
  const allowed = await api("/api/%73tats?x=%41", { jar });
  expect(allowed.status).toBe(200);
  // The app receives the one spelling the middleware decided on. The query is not touched.
  expect((await originSeen()).map((seen) => seen.path)).toContain("/api/stats?x=%41");
});

test("a path that does not decode is refused and not forwarded", async () => {
  const answer = await api("/api/stats%");
  expect(answer.status).toBe(400);
  expect(problemCode(answer.json<Problem>())).toBe("invalid_request");
  expect(await originSeen()).toEqual([]);
});

test("an escaped spelling of one of the middleware's own paths is that path", async () => {
  const answer = await view("/.well-known/consentedge/%63onsent");
  expect(answer.status).toBe(200);
  expect(answer.text).toContain('id="consentedge-data"');
  expect(await originSeenAll()).not.toContainEqual(
    expect.objectContaining({ path: expect.stringContaining("onsent") }),
  );
});
