import { beforeEach, expect, test } from "vitest";
import {
  CSP_BUDGET_PER_MINUTE,
  flushReports,
  noteFinding,
  REPORT_INTERVAL_MS,
  resetReports,
} from "../src/reports.ts";
import { call, choose, coreState, Jar, quiet, setUp, until } from "./support/harness.ts";
import { env } from "cloudflare:workers";

const CSP = "/.well-known/consentedge/csp-report";
const REPORT = "/.well-known/consentedge/report";

beforeEach(async () => {
  await setUp();
});

function cspAtCore(count = 1) {
  return until(async () => {
    const reports = (await coreState()).csp.flatMap((batch) => batch.reports);
    return reports.length >= count && reports;
  }, "Content-Security-Policy reports at core");
}

test("a report in the older form is taken, reduced and forwarded to core", async () => {
  const answer = await call(CSP, {
    method: "POST",
    headers: { "content-type": "application/csp-report", cookie: "__Host-consentedge=whatever" },
    body: JSON.stringify({
      "csp-report": {
        "document-uri": "https://site.test/shop/cart?coupon=SECRET",
        referrer: "https://search.example/?q=private",
        "violated-directive": "script-src-elem",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://tracker.example/t.js?uid=42",
        disposition: "report",
        "script-sample": "alert(1)",
      },
    }),
  });
  expect(answer.status).toBe(204);
  expect(answer.text).toBe("");
  const reports = await cspAtCore();
  expect(reports).toEqual([
    {
      directive: "script-src-elem",
      host: "tracker.example",
      path: "/t.js",
      page: "/shop/cart",
      enforced: false,
    },
  ]);
  // No query string, no referrer, no sample.
  const sent = JSON.stringify((await coreState()).csp);
  expect(sent).not.toMatch(/SECRET|private|uid=42|alert/);
});

test("a report in the Reporting API form is taken, and other reports are skipped", async () => {
  await call(CSP, {
    method: "POST",
    headers: { "content-type": "application/reports+json" },
    body: JSON.stringify([
      {
        type: "csp-violation",
        url: "https://site.test/a",
        body: {
          documentURL: "https://site.test/a?x=1",
          effectiveDirective: "connect-src",
          blockedURL: "https://api.tracker.example/collect",
          disposition: "enforce",
        },
      },
      { type: "deprecation", body: { id: "x" } },
      {
        type: "csp-violation",
        body: {
          documentURL: "https://site.test/b",
          effectiveDirective: "script-src",
          blockedURL: "inline",
        },
      },
    ]),
  });
  expect(await cspAtCore(2)).toEqual([
    { directive: "connect-src", host: "api.tracker.example", page: "/a", enforced: true },
    { directive: "script-src", keyword: "inline", page: "/b", enforced: true },
  ]);
});

test("what is not a report is answered and dropped", async () => {
  for (const body of ["", "{", "[]", '{"csp-report":{}}', "x".repeat(70_000)]) {
    const answer = await call(CSP, { method: "POST", body });
    expect(answer.status).toBe(204);
  }
  expect((await call(CSP)).status).toBe(204);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect((await coreState()).csp).toEqual([]);
});

function post(jar: Jar, body: unknown, headers: Record<string, string> = {}) {
  return call(REPORT, {
    jar,
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("the page script's report becomes findings, decided for the party of the request", async () => {
  const jar = new Jar();
  await choose(jar, "allow_selected", { selected: ["newsletter"] });
  const answer = await post(jar, {
    p: "/shop/:id",
    c: ["_perf_id", "tracker", "nl_seen", "session", "consentedge-x"],
    s: ["perf.cache", "mystery", "ui.theme"],
  });
  expect(answer.status).toBe(204);
  const findings = await until(async () => {
    const all = (await coreState()).findings.filter(
      (finding) => finding.where.path === "/shop/:id",
    );
    return all.length >= 5 && all;
  }, "findings of the page script");
  expect(findings.toSorted((a, b) => (a.name ?? "").localeCompare(b.name ?? ""))).toMatchObject([
    {
      kind: "cookie",
      decision: "blocked",
      name: "_perf_id",
      pattern: "_perf_*",
      declaration: "performance-tracking",
      where: { source: "document_cookie" },
    },
    // A name that only starts like the middleware's cookies is decided like any other.
    { kind: "cookie", decision: "unknown", name: "consentedge-x" },
    { kind: "storage", decision: "unknown", name: "mystery", where: { source: "local_storage" } },
    {
      kind: "storage",
      decision: "blocked",
      name: "perf.cache",
      pattern: "perf.*",
      declaration: "performance-tracking",
    },
    { kind: "cookie", decision: "unknown", name: "tracker" },
  ]);
  // Names the party may write are not findings, whatever the script said.
  expect(findings.map((finding) => finding.name)).not.toContain("nl_seen");
});

test("a report from another site, or one that is malformed, changes nothing", async () => {
  const jar = new Jar();
  await choose(jar, "only_required");
  const report = { p: "/x-site", c: ["tracker"], s: [] };
  expect((await post(jar, report, { "sec-fetch-site": "cross-site" })).status).toBe(204);
  expect((await post(jar, "{")).status).toBe(204);
  expect((await post(jar, { p: "/x-site", c: "tracker", s: [] })).status).toBe(204);
  expect((await post(jar, { ...report, extra: 1 })).status).toBe(204);
  // A path that is not a path is reported under the root.
  await post(jar, { p: "javascript:1?x", c: ["odd-cookie"], s: [] });
  const findings = await until(async () => {
    const all = (await coreState()).findings.filter((finding) => finding.name === "odd-cookie");
    return all.length > 0 && all;
  }, "the finding");
  expect(findings[0]?.where.path).toBe("/");
  expect(
    (await coreState()).findings.filter((finding) => finding.where.path === "/x-site"),
  ).toEqual([]);
});

test("the isolate sends a finding once a minute, with the number of times it was seen", async () => {
  resetReports();
  const input = {
    kind: "cookie" as const,
    decision: "unknown" as const,
    name: "throttled",
    where: { path: "/throttle", source: "set_cookie" as const },
  };
  const start = Date.now();
  const sent = async () =>
    (await coreState()).findings.filter((finding) => finding.name === "throttled");
  noteFinding(input);
  await flushReports(env, start);
  await until(async () => (await sent()).length === 1, "the first finding");
  for (let seen = 0; seen < 4; seen += 1) noteFinding(input);
  await flushReports(env, start + REPORT_INTERVAL_MS - 1);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(await sent()).toHaveLength(1);
  await flushReports(env, start + REPORT_INTERVAL_MS);
  const all = await until(async () => {
    const findings = await sent();
    return findings.length === 2 && findings;
  }, "the held findings");
  expect(all.map((finding) => finding.count)).toEqual([1, 4]);
  // Something that would not be a valid finding is not kept.
  noteFinding({ ...input, where: { path: "no-slash", source: "set_cookie" } });
  noteFinding({ ...input, name: "" });
});

test("Content-Security-Policy reports are bounded per isolate and taken from this site only", async () => {
  const violation = (index: number) => ({
    "csp-report": {
      "document-uri": `https://site.test/p${index}`,
      "violated-directive": "connect-src",
      "effective-directive": "connect-src",
      "blocked-uri": `https://h${index}.attacker.example/x`,
      disposition: "report",
    },
  });
  const send = (index: number, headers: Record<string, string> = {}) =>
    call(CSP, {
      method: "POST",
      headers: { "content-type": "application/csp-report", ...headers },
      body: JSON.stringify(violation(index)),
    });
  // A request that says it comes from another site is not a browser's report for this one.
  expect((await send(9001, { "sec-fetch-site": "cross-site" })).status).toBe(204);
  expect((await send(9002, { origin: "https://attacker.example" })).status).toBe(204);
  // The isolate passes on a bounded number a minute, whoever sends them.
  for (let index = 0; index < CSP_BUDGET_PER_MINUTE + 40; index += 1) {
    expect((await send(index, { "sec-fetch-site": "same-origin" })).status).toBe(204);
  }
  await quiet();
  const hosts = (await coreState()).csp.flatMap((batch) => batch.reports.map((r) => r.host));
  expect(hosts).toHaveLength(CSP_BUDGET_PER_MINUTE);
  expect(hosts).not.toContain("h9001.attacker.example");
  expect(hosts).not.toContain("h9002.attacker.example");
});
