import { problemCode, type Problem } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import { PRIVACY_MD, VARIABLES } from "./support/fixtures.ts";
import {
  api,
  call,
  choose,
  consentsOf,
  core,
  coreState,
  forwardedClaims,
  html,
  Jar,
  jsonPage,
  origin,
  originSeen,
  pageData,
  setUp,
  until,
  view,
  visitorOf,
} from "./support/harness.ts";

const CONSENT = "/.well-known/consentedge/consent";
/** What the test policy offers a visitor everywhere on the site. */
const EVERYWHERE = ["heatmaps", "newsletter", "performance-tracking"];
/** The consent page a visitor is sent to when it enters the portal at `/portal/orders`. */
const PORTAL_ENTRY = `${CONSENT}?return=%2Fportal%2Forders`;

beforeEach(async () => {
  await setUp();
  await origin({
    pages: {
      "/portal": html("<h1>Portal</h1>", "portal-terms"),
      "/portal/orders": html("<h1>Orders</h1>", "portal-terms"),
      "/portal/api/orders": jsonPage({}, "portal-terms"),
      "/portal/api/insights": jsonPage({}, "portal-insights"),
    },
  });
});

function boxes(text: string): string[] {
  return [...text.matchAll(/<input type="checkbox"[^>]*value="([^"]+)"/g)].map(
    (match) => match[1] ?? "",
  );
}

function driftOf(kind: string) {
  return until(async () => {
    const reports = (await coreState()).drift.filter((report) => report.kind === kind);
    return reports.length > 0 && reports;
  }, `drift ${kind}`);
}

function findingsOf(decision: string, count = 1) {
  return until(async () => {
    const findings = (await coreState()).findings.filter(
      (finding) => finding.decision === decision,
    );
    return findings.length >= count && findings;
  }, `findings ${decision}`);
}

test("outside a zone the visitor is asked only for what is active there", async () => {
  const jar = new Jar();
  const asked = await view("/", { jar });
  expect(asked.headers.get("location")).toBe(`${CONSENT}?return=%2F`);
  const page = await view(asked.headers.get("location") ?? "", { jar });
  // The declarations of the portal get no box here, and are not in what the page presents.
  expect(pageData(page).echo).toMatchObject({ offered: EVERYWHERE, presented: EVERYWHERE });
  expect(boxes(page.text).toSorted()).toEqual(EVERYWHERE);
  await choose(jar, "allow_all");
  const { consents } = await consentsOf(visitorOf(jar));
  expect(consents[0]?.presented).toEqual(EVERYWHERE);
  expect((await view("/", { jar })).status).toBe(200);
});

test("entering a zone shows the consent page for the zone's unanswered declarations only", async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const visitor = visitorOf(jar);

  // The first page inside the zone is interrupted, whatever its route reaches.
  const entry = await view("/portal/orders", { jar });
  expect(entry.status).toBe(302);
  expect(entry.headers.get("location")).toBe(PORTAL_ENTRY);
  expect(await originSeen()).toEqual([]);

  const page = await view(PORTAL_ENTRY, { jar });
  expect(page.status).toBe(200);
  // The optional declaration of the zone has a box. The required one is presented without.
  expect(pageData(page).echo).toMatchObject({
    offered: ["portal-insights"],
    presented: ["portal-insights", "portal-terms"],
  });
  expect(boxes(page.text)).toEqual(["portal-insights"]);
  expect(page.text).toContain('id="d-portal-terms"');
  expect(page.text).toContain("This is required to use the portal.");
  // Nothing else of the policy's declarations is shown again; the free text stays.
  expect(page.text).not.toContain("We send you our newsletter.");
  expect(page.text).not.toContain("We measure which pages are used.");
  expect(page.text).toContain("Write to Jo Privacy with any question.");
  // The same page, with the same three buttons.
  expect([...page.text.matchAll(/data-button="([a-z_]+)"/g)].map((match) => match[1])).toEqual([
    "allow_all",
    "only_required",
    "allow_selected",
  ]);

  const chosen = await choose(jar, "only_required", { page: PORTAL_ENTRY });
  expect(chosen.status).toBe(200);
  expect(chosen.json<{ redirect: string }>().redirect).toBe("/portal/orders");
  // The record states what was presented, with its own proof, for the same visitor.
  expect(visitorOf(jar)).toBe(visitor);
  const { state, consents } = await consentsOf(visitor, 2);
  const record = consents[1];
  expect(record).toMatchObject({
    presented: ["portal-insights", "portal-terms"],
    granted: [],
    version: 1,
  });
  expect(Object.keys(record?.offered ?? {})).toEqual(["portal-insights"]);
  expect(state.proofs[record?.id ?? ""]?.proof).toMatchObject({ surface: "consent_page" });

  // The visitor proceeds, and is not shown any of it again for this version.
  expect((await view("/portal/orders", { jar })).status).toBe(200);
  expect((await view("/portal", { jar })).status).toBe(200);
  expect((await view(PORTAL_ENTRY, { jar })).status).toBe(302);
  expect(await forwardedClaims("/portal/orders")).toMatchObject({
    ent: ["account", "consentedge", "newsletter", "portal-terms"],
  });
  // Outside the zone nothing of it is entitled, and the earlier choice stands.
  await origin({ pages: { "/": html("<h1>Home</h1>", "") } });
  expect((await view("/", { jar })).status).toBe(200);
  expect(await forwardedClaims("/")).toMatchObject({
    ent: ["account", "consentedge", "newsletter"],
  });
});

test("a new visitor who arrives inside a zone is asked for everything that is active there", async () => {
  const jar = new Jar();
  const entry = await view("/portal/orders", { jar });
  expect(entry.headers.get("location")).toBe(PORTAL_ENTRY);
  const page = await view(PORTAL_ENTRY, { jar });
  expect(pageData(page).echo).toMatchObject({
    offered: [...EVERYWHERE, "portal-insights"].toSorted(),
    presented: [...EVERYWHERE, "portal-insights", "portal-terms"].toSorted(),
  });
  // The visitor has not read the policy yet: all of it is shown.
  expect(page.text).toContain("We keep your email address to sign you in.");
  await choose(jar, "allow_all", { page: PORTAL_ENTRY });
  expect((await view("/portal/orders", { jar })).status).toBe(200);
  expect((await view("/", { jar })).status).toBe(200);
});

test("a zone that only has a required declaration is presented without a box, and any button proceeds", async () => {
  // The same policy without the optional declaration of the portal.
  const start = PRIVACY_MD.indexOf("<!-- consentedge:declaration\nid: portal-insights");
  const end = PRIVACY_MD.indexOf("## Contact");
  await core({
    reset: true,
    policy: { content: PRIVACY_MD.slice(0, start) + PRIVACY_MD.slice(end), variables: VARIABLES },
  });
  const jar = new Jar();
  await choose(jar, "only_required");
  expect((await view("/portal", { jar })).headers.get("location")).toBe(
    `${CONSENT}?return=%2Fportal`,
  );
  const page = await view(`${CONSENT}?return=%2Fportal`, { jar });
  expect(pageData(page).echo).toMatchObject({ offered: [], presented: ["portal-terms"] });
  expect(boxes(page.text)).toEqual([]);
  await choose(jar, "allow_all", { page: `${CONSENT}?return=%2Fportal` });
  const { consents } = await consentsOf(visitorOf(jar), 2);
  expect(consents[1]).toMatchObject({ offered: {}, granted: [], presented: ["portal-terms"] });
  expect((await view("/portal", { jar })).status).toBe(200);
});

test("an API request inside a zone without the needed answer is refused", async () => {
  // Nobody was presented the zone's required declaration yet.
  const nobody = await api("/portal/api/orders");
  expect(nobody.status).toBe(403);
  const problem = nobody.json<Problem & { declarations: string[]; consent: string }>();
  expect(problemCode(problem)).toBe("consent_required");
  expect(problem.declarations).toEqual(["portal-terms"]);
  expect(problem.consent).toBe(CONSENT);

  // A visitor who answered the rest of the site has not answered the zone either.
  const jar = new Jar();
  await choose(jar, "allow_all");
  expect((await api("/portal/api/orders", { jar })).status).toBe(403);
  expect(await originSeen()).toEqual([]);

  // After the zone's page the required declaration counts; the declined optional one does not.
  await choose(jar, "only_required", { page: PORTAL_ENTRY });
  expect((await api("/portal/api/orders", { jar })).status).toBe(200);
  const declined = await api("/portal/api/insights", { jar });
  expect(declined.status).toBe(403);
  expect(declined.json<{ declarations: string[] }>().declarations).toEqual(["portal-insights"]);
});

test("cookies, scripts, hosts and storage keys of a zoned declaration are permitted only inside its zones", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  await choose(jar, "allow_all", { page: PORTAL_ENTRY });
  const body =
    '<script src="/portal-insights.js"></script><script src="/app.js"></script><h1>Page</h1>';
  const headers = (processed: string): [string, string][] => [
    ["content-type", "text/html; charset=utf-8"],
    ["Consentedge-Processed", processed],
    ["set-cookie", "_portal_view=1; Path=/"],
  ];
  const document = `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
  await origin({
    pages: {
      "/portal/orders": { headers: headers("portal-terms, portal-insights"), body: document },
      "/": { headers: headers(""), body: document },
    },
  });
  const config = (text: string) =>
    JSON.parse((/data-consentedge="([^"]+)"/.exec(text)?.[1] ?? "").replaceAll("&quot;", '"')) as {
      a: string[][];
      x: string[][];
    };
  const csp = (answer: { headers: Headers }) =>
    answer.headers.get("content-security-policy-report-only") ?? "";

  // Inside the zone everything of the declaration is permitted.
  jar.cookies.set("_portal_id", "7");
  const inside = await view("/portal/orders", { jar });
  expect(inside.status).toBe(200);
  expect(inside.setCookies).toContain("_portal_view=1; Path=/");
  expect(inside.text).toContain('src="/portal-insights.js"');
  expect(csp(inside)).toContain("insights.example");
  expect(config(inside.text).a[0]).toContain("_portal_*");
  expect(config(inside.text).a[1]).toContain("portal.*");
  const seenInside = (await originSeen()).findLast((seen) => seen.path === "/portal/orders");
  expect(seenInside?.headers["cookie"]).toContain("_portal_id=7");

  // Outside the zone none of it is.
  const outside = await view("/", { jar });
  expect(outside.status).toBe(200);
  expect(outside.setCookies).not.toContain("_portal_view=1; Path=/");
  expect(outside.text).not.toContain("portal-insights.js");
  expect(outside.text).toContain('src="/app.js"');
  expect(csp(outside)).not.toContain("insights.example");
  expect(config(outside.text).a[0]).not.toContain("_portal_*");
  expect(config(outside.text).a[1]).not.toContain("portal.*");
  // The cookie the browser sent is kept from the app, and stays in the browser: leaving a zone
  // expires nothing.
  const seenOutside = (await originSeen()).findLast((seen) => seen.path === "/");
  expect(seenOutside?.headers["cookie"] ?? "").not.toContain("_portal_id");
  expect(outside.setCookies.filter((cookie) => cookie.startsWith("_portal_"))).toEqual([]);
  expect(jar.cookies.get("_portal_id")).toBe("7");
  expect(config(outside.text).x[0]).not.toContain("_portal_*");
  expect(config(outside.text).x[1]).not.toContain("portal.*");

  // The writes outside the zone are findings that say so. The request cookie is none.
  const findings = await findingsOf("outside_zone", 2);
  expect(findings.toSorted((a, b) => a.kind.localeCompare(b.kind))).toMatchObject([
    {
      kind: "cookie",
      decision: "outside_zone",
      name: "_portal_view",
      pattern: "_portal_*",
      declaration: "portal-insights",
      where: { path: "/", source: "set_cookie" },
    },
    {
      kind: "script",
      decision: "outside_zone",
      name: "/portal-insights.js",
      declaration: "portal-insights",
      where: { path: "/", source: "html" },
    },
  ]);

  // A write a script tried on a page outside the zone is decided for that page.
  await call("/.well-known/consentedge/report", {
    jar,
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ p: "/", l: "/", c: ["_portal_late"], s: ["portal.layout"] }),
  });
  const reported = await until(async () => {
    const found = (await coreState()).findings.filter(
      (finding) =>
        finding.where.source === "document_cookie" || finding.where.source === "local_storage",
    );
    return found.length >= 2 && found;
  }, "the page script's findings");
  expect(reported.map((finding) => finding.decision)).toEqual(["outside_zone", "outside_zone"]);
  // The same names inside the zone are allowed: nothing more is reported.
  await call("/.well-known/consentedge/report", {
    jar,
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ p: "/portal/orders", l: "/portal/orders", c: ["_portal_late"], s: [] }),
  });
});

test("an app that processes a zoned declaration outside its zones is reported", async () => {
  const jar = new Jar();
  await choose(jar, "allow_all");
  await choose(jar, "allow_all", { page: PORTAL_ENTRY });
  await origin({
    pages: {
      // The handler ran code of the portal's declaration on a path outside the portal.
      "/api/stats": jsonPage({}, "performance-tracking, portal-insights"),
      // The route map lets this route reach the declaration, outside its zones.
      "/api/insights": jsonPage({}, ""),
    },
  });
  expect((await api("/api/stats", { jar })).status).toBe(200);
  const [processed] = await driftOf("processed_outside_zone");
  expect(processed).toMatchObject({
    kind: "processed_outside_zone",
    method: "GET",
    path: "/api/stats",
    declarations: ["portal-insights"],
    policyVersion: 1,
  });
  // It is reported as that, and not also as something the party was not entitled to.
  expect((await coreState()).drift.map((report) => report.kind)).not.toContain(
    "processed_not_entitled",
  );

  // The declaration is not available on that path: the request is not stopped, and the route
  // itself is a finding.
  expect((await api("/api/insights", { jar })).status).toBe(200);
  const [route] = await driftOf("route_outside_zone");
  expect(route).toMatchObject({
    method: "GET",
    path: "/api/insights",
    declarations: ["portal-insights"],
  });
  // Inside the zone the same declaration is no drift.
  expect((await api("/portal/api/insights", { jar })).status).toBe(200);
  expect(
    (await coreState()).drift.filter((report) => report.path === "/portal/api/insights"),
  ).toEqual([]);
});

test("a declaration presented once for a version is not presented again, whichever zone", async () => {
  // The portal's declarations are active in a second zone as well.
  await core({
    reset: true,
    policy: {
      content: PRIVACY_MD.replaceAll("zones: /portal/*", "zones: /portal/*, /orders/*"),
      variables: VARIABLES,
    },
  });
  await origin({ pages: { "/orders/1": html("<h1>Order</h1>", "") } });
  const jar = new Jar();
  await choose(jar, "only_required");
  expect((await view("/orders/1", { jar })).headers.get("location")).toBe(
    `${CONSENT}?return=%2Forders%2F1`,
  );
  await choose(jar, "only_required", { page: `${CONSENT}?return=%2Forders%2F1` });
  expect((await view("/orders/1", { jar })).status).toBe(200);
  // The other zone of the same declarations asks nothing.
  expect((await view("/portal/orders", { jar })).status).toBe(200);
  expect((await consentsOf(visitorOf(jar), 2)).consents).toHaveLength(2);
});

test("a choice for a zone is taken only for what its page presented", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  // The page of the zone, posted as if it had presented less than it did.
  const forged = await choose(jar, "allow_all", {
    page: PORTAL_ENTRY,
    change: (body) => {
      body["presented"] = ["portal-insights"];
    },
  });
  expect(forged.status).toBe(409);
  // A token is for exactly what its page presented: one made outside the zone is not taken for
  // the zone's page.
  const elsewhere = pageData(await view(`${CONSENT}?return=%2F`, { jar: new Jar() }));
  const reused = await choose(jar, "allow_all", {
    page: PORTAL_ENTRY,
    change: (body) => {
      body["token"] = elsewhere.echo.token;
    },
  });
  expect(reused.status).toBe(409);
  expect((await api("/portal/api/orders", { jar })).status).toBe(403);
});
