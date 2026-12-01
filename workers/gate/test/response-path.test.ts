import { beforeEach, expect, test } from "vitest";
import {
  age,
  api,
  call,
  choose,
  core,
  coreState,
  html,
  Jar,
  jsonPage,
  origin,
  originSeenAll,
  setUp,
  until,
  view,
  type Answer,
} from "./support/harness.ts";

let jar: Jar;

beforeEach(async () => {
  await setUp();
  jar = new Jar();
});

/** A visitor who allowed only the newsletter. */
async function newsletterOnly(): Promise<void> {
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
}

function driftAt(path: string) {
  return until(async () => {
    const reports = (await coreState()).drift.filter((report) => report.path === path);
    return reports.length > 0 && reports;
  }, `drift at ${path}`);
}

function findingsAt(path: string, count = 1) {
  return until(async () => {
    const findings = (await coreState()).findings.filter((finding) => finding.where.path === path);
    return findings.length >= count && findings;
  }, `findings at ${path}`);
}

test("the app's contract headers never reach the browser", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      "/api/items/1": {
        headers: [
          ["content-type", "application/json"],
          ["Consentedge-Processed", "account"],
          ["Consentedge-Identity", "none"],
          ["Consentedge-Consent", "leaked"],
          ["x-app", "kept"],
        ],
        body: "{}",
      },
    },
  });
  const answer = await api("/api/items/1", { jar });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("consentedge-processed")).toBeNull();
  expect(answer.headers.get("consentedge-identity")).toBeNull();
  expect(answer.headers.get("consentedge-consent")).toBeNull();
  expect(answer.headers.get("x-app")).toBe("kept");
});

test("processed declarations that fit the route map are no drift", async () => {
  await choose(jar, "allow_all");
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
  await api("/api/stats", { jar });
  await origin({ pages: { "/api/items/2": jsonPage({}) } });
  await api("/api/items/2", { jar });
  // The second request has drift; when it has arrived, the first has not produced any.
  await driftAt("/api/items/:id");
  expect((await coreState()).drift.filter((report) => report.path === "/api/stats")).toEqual([]);
});

test("a mismatch with the route map is reported as drift, by kind", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      // Processed something the route map does not list for the route, and something the
      // party is not entitled to.
      "/api/items/3": jsonPage({}, "account, newsletter, performance-tracking"),
      // No header at all.
      "/api/items/4": jsonPage({}),
      // A page the route map does not know.
      "/unmapped": html("<p>x</p>", ""),
    },
  });
  await api("/api/items/3", { jar });
  await api("/api/items/3", { jar });
  await api("/api/items/4", { jar, method: "GET" });
  await view("/unmapped", { jar });

  const mapped = await until(async () => {
    const reports = (await coreState()).drift.filter((report) => report.path === "/api/items/:id");
    return reports.length >= 3 && reports;
  }, "three drift reports");
  const byKind = Object.fromEntries(mapped.map((report) => [report.kind, report]));
  expect(byKind["processed_unmapped"]).toMatchObject({
    method: "GET",
    declarations: ["newsletter", "performance-tracking"],
    policyVersion: 1,
  });
  expect(byKind["processed_not_entitled"]).toMatchObject({
    declarations: ["performance-tracking"],
  });
  expect(byKind["processed_missing"]).toMatchObject({ declarations: ["account"] });
  // The path of a report is the route pattern, or the path without query.
  const [unmapped] = await driftAt("/unmapped");
  expect(unmapped).toMatchObject({ kind: "route_unmapped", declarations: [] });
});

test("files of the site that are neither pages nor endpoints are not reported as unmapped", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      "/logo.svg": { headers: [["content-type", "image/svg+xml"]], body: "<svg/>" },
      // What the SDK answers by itself, such as the app's key set: a document, but not from a
      // handler of the app, so without the header.
      "/.well-known/jwks.json": {
        headers: [["content-type", "application/json"]],
        body: '{"keys":[]}',
      },
      "/marker": html("<p>x</p>", ""),
    },
  });
  await api("/logo.svg", { jar });
  await api("/.well-known/jwks.json", { jar });
  await view("/marker", { jar });
  await driftAt("/marker");
  const reported = (await coreState()).drift.map((report) => report.path);
  expect(reported).not.toContain("/logo.svg");
  expect(reported).not.toContain("/.well-known/jwks.json");
});

test("Set-Cookie of the app is filtered by the party's entitlements, and findings are reported", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      "/api/items/5": {
        headers: [
          ["content-type", "application/json"],
          ["Consentedge-Processed", "account"],
          ["set-cookie", "session=abc; Path=/; HttpOnly"],
          ["set-cookie", "nl_seen=1; Path=/"],
          ["set-cookie", "_perf_id=77; Path=/; Domain=.site.test"],
          ["set-cookie", "tracker=zzz; Path=/"],
          ["set-cookie", "__Host-consentedge=forged; Path=/"],
          ["set-cookie", "_perf_old=; Path=/shop; Domain=site.test; Max-Age=0"],
          ["set-cookie", "consentedge_tracker_uid=1; Path=/"],
          // Values that look like a removal and set a cookie.
          ["set-cookie", "t1=abc; Max-Age=0999999"],
          ["set-cookie", "t2=abc; Max-Age=0; Max-Age=31536000"],
          ["set-cookie", "t3=abc; Max-Age=0x"],
          // A removal that carries a value: only the removal is passed on.
          ["set-cookie", "t4=payload; Max-Age=3600; Max-Age=0; SameSite=None"],
        ],
        body: "{}",
      },
    },
  });
  const answer = await api("/api/items/5", { jar });
  expect(answer.setCookies).toEqual([
    "session=abc; Path=/; HttpOnly",
    "nl_seen=1; Path=/",
    // Removing a cookie is always allowed. The middleware writes the removal itself.
    "_perf_old=; Max-Age=0; Path=/shop; Domain=site.test; Secure",
    "t4=; Max-Age=0; Secure",
  ]);
  const findings = await findingsAt("/api/items/:id", 6);
  expect(findings.toSorted((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))).toMatchObject([
    {
      kind: "cookie",
      decision: "blocked",
      name: "_perf_id",
      pattern: "_perf_*",
      declaration: "performance-tracking",
      host: "site.test",
      where: { path: "/api/items/:id", source: "set_cookie" },
      count: 1,
    },
    // A name that only starts like the middleware's cookies is no cookie of the middleware.
    { kind: "cookie", decision: "unknown", name: "consentedge_tracker_uid" },
    { kind: "cookie", decision: "unknown", name: "t1" },
    { kind: "cookie", decision: "unknown", name: "t2" },
    { kind: "cookie", decision: "unknown", name: "t3" },
    { kind: "cookie", decision: "unknown", name: "tracker", where: { source: "set_cookie" } },
  ]);
  // A finding names no value.
  expect(JSON.stringify(findings)).not.toContain("zzz");
});

test("cookies stripped from a request are reported once, with their count", async () => {
  await newsletterOnly();
  await origin({ pages: { "/api/items/6": jsonPage({}, "account") } });
  for (let request = 0; request < 3; request += 1) {
    await api("/api/items/6", {
      headers: { cookie: `${jar.header()}; tracker=secret-value; _perf_id=1` },
    });
  }
  const findings = await findingsAt("/api/items/:id", 2);
  const tracker = findings.filter((finding) => finding.name === "tracker");
  // The first sighting is sent at once; the next ones are counted and held back for a minute.
  expect(tracker).toMatchObject([
    { decision: "unknown", where: { source: "request_cookie" }, count: 1 },
  ]);
  expect(JSON.stringify(findings)).not.toContain("secret-value");
});

const PAGE = `<!doctype html><html lang="en"><head><title>Shop</title>
<script src="/app.js"></script>
<script src="https://cdn.analytics.example/tag/v1.js"></script>
<script src="https://evil.example/x.js?id=1"></script>
<script src="/undeclared.js"></script>
<script>window.inline = 1;</script>
<script data-consentedge-declaration="performance-tracking">window.perf = 1;</script>
<script data-consentedge-declaration="newsletter">window.nl = 1;</script>
</head><body><h1>Shop</h1></body></html>`;

function shop(): Promise<void> {
  return origin({
    pages: {
      "/": {
        headers: [
          ["content-type", "text/html; charset=utf-8"],
          ["Consentedge-Processed", ""],
          ["etag", '"v1"'],
          ["cache-control", "public, max-age=600"],
        ],
        body: PAGE,
      },
    },
  });
}

function scripts(answer: Answer): string[] {
  return [...answer.text.matchAll(/<script[^>]*>[^<]*<\/script>/g)].map((match) => match[0]);
}

test("script tags no consented declaration permits are removed from the page", async () => {
  await newsletterOnly();
  await shop();
  const page = await view("/", { jar });
  expect(page.status).toBe(200);
  const kept = scripts(page).join("\n");
  expect(kept).toContain('src="/app.js"');
  expect(kept).toContain("window.inline = 1;");
  expect(kept).toContain("window.nl = 1;");
  expect(kept).not.toContain("cdn.analytics.example");
  expect(kept).not.toContain("evil.example");
  expect(kept).not.toContain("/undeclared.js");
  expect(kept).not.toContain("window.perf");
  expect(page.text).toContain("<h1>Shop</h1>");

  const findings = (await findingsAt("/", 4)).filter((finding) => finding.kind === "script");
  expect(
    findings.toSorted((a, b) => (a.host ?? a.name ?? "").localeCompare(b.host ?? b.name ?? "")),
  ).toMatchObject([
    // The inline script tied to a declaration the party did not allow.
    { decision: "blocked", declaration: "performance-tracking", where: { source: "html" } },
    { decision: "unknown", name: "/undeclared.js" },
    {
      decision: "blocked",
      host: "cdn.analytics.example",
      name: "/tag/v1.js",
      pattern: "cdn.analytics.example/tag/*.js",
      declaration: "performance-tracking",
    },
    // No query string is kept.
    { decision: "unknown", host: "evil.example", name: "/x.js" },
  ]);
});

test("with consent the declared scripts stay", async () => {
  await choose(jar, "allow_all");
  await shop();
  const kept = scripts(await view("/", { jar })).join("\n");
  expect(kept).toContain("https://cdn.analytics.example/tag/v1.js");
  expect(kept).toContain("window.perf = 1;");
  expect(kept).not.toContain("evil.example");
});

test("the Content-Security-Policy follows the consent state and is report-only by default", async () => {
  await newsletterOnly();
  await shop();
  const page = await view("/", { jar });
  expect(page.headers.get("content-security-policy")).toBeNull();
  const policy = page.headers.get("content-security-policy-report-only") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonce).toBeDefined();
  expect(policy).toBe(
    [
      "default-src 'self' data: blob:",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "report-uri /.well-known/consentedge/csp-report",
      "report-to consentedge",
    ].join("; "),
  );
  expect(page.headers.get("reporting-endpoints")).toBe(
    'consentedge="/.well-known/consentedge/csp-report"',
  );
  // Every script the middleware keeps carries the nonce.
  for (const tag of scripts(page)) expect(tag).toContain(`nonce="${nonce}"`);
  // The page was made for this party: it is not stored and not revalidated.
  expect(page.headers.get("cache-control")).toBe("private, no-cache");
  expect(page.headers.get("etag")).toBeNull();

  const all = new Jar();
  await choose(all, "allow_all");
  const allowed = (await view("/", { jar: all })).headers.get(
    "content-security-policy-report-only",
  );
  expect(allowed).toContain(
    "default-src 'self' data: blob: *.analytics.example cdn.analytics.example;",
  );
  expect(allowed).toMatch(/script-src 'self' 'nonce-[^']+' cdn\.analytics\.example;/);
});

test("a site switched to enforcing sends the enforcing header", async () => {
  await newsletterOnly();
  await shop();
  // The switch is in core's dashboard. The middleware reads the site's settings from core.
  await core({ settings: { cspMode: "enforce" } });
  await age();
  await view("/", { jar });
  const page = await view("/", { jar });
  expect(page.headers.get("content-security-policy-report-only")).toBeNull();
  expect(page.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");
});

test("the page script is injected first, with the patterns the party is entitled to", async () => {
  await newsletterOnly();
  await shop();
  const page = await view("/", { jar });
  const [first] = scripts(page);
  expect(first).toContain('src="/.well-known/consentedge/gate.js"');
  expect(page.text.indexOf("gate.js")).toBeLessThan(page.text.indexOf("/app.js"));
  const config = /data-consentedge="([^"]+)"/.exec(first ?? "")?.[1] ?? "";
  expect(JSON.parse(config.replaceAll("&quot;", '"'))).toEqual({
    // The middleware's own cookies are in no list: no script writes them.
    a: [["nl_*", "session", "theme"], ["ui.*"]],
    // The patterns of every declaration the party is entitled to nowhere on the site.
    x: [
      ["_heat", "_perf_*", "_portal_*", "offers", "portal_session", "team"],
      ["perf.*", "portal.*"],
    ],
    r: "/.well-known/consentedge/report",
    p: "/",
    // The path of the page: the script's report is decided for it.
    l: "/",
  });
  const script = await view("/.well-known/consentedge/gate.js");
  expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(script.text.length).toBeGreaterThan(500);
  expect(script.text.length).toBeLessThan(4000);
});

test("every page gets the permanent links to the policy and the privacy portal", async () => {
  await newsletterOnly();
  await shop();
  const page = await view("/", { jar, vars: { PORTAL_URL: "https://privacy.example/portal" } });
  const footer = /<footer data-consentedge="links"[\s\S]*?<\/footer>/.exec(page.text)?.[0] ?? "";
  expect(footer).toContain('<a href="/.well-known/consentedge/policy">Privacy policy</a>');
  expect(footer).toContain(
    '<a href="https://privacy.example/portal" rel="noopener">Privacy portal</a>',
  );
  expect(page.text.indexOf(footer)).toBeGreaterThan(page.text.indexOf("<h1>Shop</h1>"));
  // Without PORTAL_URL the portal is core's.
  expect((await view("/", { jar })).text).toContain('<a href="https://core.test" rel="noopener">');
});

test("what is not HTML is passed on as it is", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      "/data.bin": {
        headers: [
          ["content-type", "application/octet-stream"],
          ["etag", '"b1"'],
        ],
        body: "<script src='https://evil.example/x.js'></script>",
      },
    },
  });
  const answer = await api("/data.bin", { jar });
  expect(answer.text).toBe("<script src='https://evil.example/x.js'></script>");
  expect(answer.headers.get("etag")).toBe('"b1"');
  expect(answer.headers.get("content-security-policy-report-only")).toBeNull();
});

test("a redirect of the app is passed on, with the site's own origin", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      "/old": { status: 302, headers: [["location", "https://origin.test/new?x=1"]], body: "" },
    },
  });
  const answer = await view("/old", { jar });
  expect(answer.status).toBe(302);
  expect(answer.headers.get("location")).toBe("https://site.test/new?x=1");
});

test("on a route the map does not know, what was processed is held against the entitlements", async () => {
  await newsletterOnly();
  await origin({
    pages: { "/hidden": jsonPage({}, "performance-tracking, Not An ID, newsletter") },
  });
  expect((await api("/hidden", { jar })).status).toBe(200);
  const drift = await until(async () => {
    const reports = (await coreState()).drift.filter((report) => report.path === "/hidden");
    return reports.length >= 3 && reports;
  }, "drift at /hidden");
  const byKind = Object.fromEntries(drift.map((report) => [report.kind, report.declarations]));
  expect(byKind).toEqual({
    // The report says what the unmapped route processed.
    route_unmapped: ["newsletter", "performance-tracking"],
    processed_not_entitled: ["performance-tracking"],
    // An entry that is no declaration ID is drift of its own. The entry is not repeated.
    processed_invalid: ["newsletter", "performance-tracking"],
  });
  expect(JSON.stringify(drift)).not.toContain("Not An ID");
});

test("an app that serves no route map is reported: nothing is validated before forwarding", async () => {
  await setUp({ routes: false });
  await origin({ pages: { "/api/stats": jsonPage({}, "") } });
  // Without a map the request cannot be refused.
  expect((await api("/api/stats")).status).toBe(200);
  const [missing] = await driftAt("/.well-known/consentedge/routes.json");
  expect(missing).toMatchObject({ kind: "route_map_missing", method: "GET", declarations: [] });
});

test("the documents the app serves for the middleware set no cookies and carry no contract header", async () => {
  await newsletterOnly();
  await origin({
    pages: {
      "/.well-known/consentedge/PRIVACY.md": { body: "unused" },
    },
  });
  jar.cookies.set("tracker", "1");
  for (const path of [
    "/.well-known/consentedge/PRIVACY.md",
    "/.well-known/consentedge/routes.json",
    "/.well-known/consentedge/identity",
  ]) {
    const answer = await api(path, { jar, headers: { "Consentedge-Consent": "forged" } });
    expect(answer.status, path).toBe(200);
    expect(answer.setCookies, path).toEqual([]);
    expect(answer.headers.get("Consentedge-Identity"), path).toBeNull();
    expect(answer.headers.get("Consentedge-Processed"), path).toBeNull();
  }
  const seen = (await originSeenAll()).filter((request) =>
    request.path.startsWith("/.well-known/consentedge/"),
  );
  for (const request of seen) {
    expect(request.headers["consentedge-consent"]).toBeUndefined();
    // No cookie of the middleware and no cookie the party may not send reaches the app.
    expect(request.headers["cookie"] ?? "").not.toMatch(/consentedge|tracker/);
    if (!request.path.endsWith("/identity")) expect(request.headers["cookie"]).toBeUndefined();
  }
});

test("a protocol switch is passed on with its headers filtered", async () => {
  await newsletterOnly();
  const answer = await call("/socket", { jar, headers: { upgrade: "websocket" } });
  expect(answer.status).toBe(101);
  expect(answer.setCookies).toEqual(["session=s1; Path=/"]);
  expect(answer.headers.get("Consentedge-Identity")).toBeNull();
  expect(answer.headers.get("Consentedge-Processed")).toBeNull();
});
