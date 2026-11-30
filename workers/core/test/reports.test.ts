/**
 * What the middleware reports after responses (protocol §12): findings, drift and
 * Content-Security-Policy violations are stored once and counted up.
 */
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { at, inForce, setUp, type Json } from "./support/fixtures.ts";
import { call, callAdmin, callJson, clearRecords, registerApp } from "./support/harness.ts";

const APP = "app-gate";
const OTHER = "app-b";

beforeEach(async () => {
  await clearRecords();
  await registerApp(APP);
  await registerApp(OTHER);
  await setUp();
});

const unknownCookie = (count = 1, seenAt = at(-1000)) => ({
  kind: "cookie",
  decision: "unknown",
  name: "_ga",
  host: "example.org",
  where: { path: "/pricing", source: "set_cookie" },
  count,
  seenAt,
});

function report(path: string, body: unknown, gate: "app-gate" | "app-b" = APP) {
  return callJson<Json>(`/v1/apps/${APP}/${path}`, { gate, body });
}

test("findings are stored once and counted up, with what a catalogue lookup needs", async () => {
  const first = at(-60_000);
  const last = at(-1000);
  const blocked = {
    kind: "script",
    decision: "blocked",
    name: "/tag/v2.js",
    pattern: "cdn.analytics.example/tag/*.js",
    declaration: "analytics",
    host: "cdn.analytics.example",
    where: { path: "/", source: "html" },
    count: 4,
    seenAt: last,
  };
  const sent = await report("findings", {
    findings: [unknownCookie(2, first), blocked, unknownCookie(3, last)],
  });
  expect(sent.status).toBe(202);
  expect(sent.body).toEqual({ accepted: 3 });
  await report("findings", { findings: [unknownCookie(5, at(-30_000))] });
  // The same cookie on another page is another finding: where it was seen is part of it.
  await report("findings", {
    findings: [{ ...unknownCookie(), where: { path: "/blog/:slug", source: "document_cookie" } }],
  });

  const listed = await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}`);
  expect(listed.status).toBe(200);
  expect(listed.body.findings).toHaveLength(3);
  const cookie = listed.body.findings.find(
    (finding) => finding["name"] === "_ga" && finding["where"].source === "set_cookie",
  );
  expect(cookie).toMatchObject({
    app: APP,
    kind: "cookie",
    decision: "unknown",
    name: "_ga",
    host: "example.org",
    where: { path: "/pricing", source: "set_cookie" },
    count: 10,
    firstSeenAt: first,
    lastSeenAt: last,
  });
  const script = listed.body.findings.find((finding) => finding["kind"] === "script");
  expect(script).toMatchObject({
    decision: "blocked",
    name: "/tag/v2.js",
    pattern: "cdn.analytics.example/tag/*.js",
    declaration: "analytics",
    host: "cdn.analytics.example",
    count: 4,
  });
  expect(
    (await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}&kind=script`)).body.findings,
  ).toHaveLength(1);
  expect(
    (await callAdmin<{ findings: Json[] }>(`/findings?decision=unknown`)).body.findings,
  ).toHaveLength(2);

  // A finding that was dealt with is removed, and comes back when it is seen again.
  const key = cookie?.["key"] as string;
  expect((await callAdmin(`/findings/${key}`, { method: "DELETE" })).status).toBe(204);
  expect((await callAdmin(`/findings/${key}`, { method: "DELETE" })).status).toBe(404);
  await report("findings", { findings: [unknownCookie(1)] });
  const back = await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}&kind=cookie`);
  expect(back.body.findings.find((finding) => finding["key"] === key)?.["count"]).toBe(1);
});

test("a finding carries no party, no value and no query string", async () => {
  const refused = async (finding: Record<string, unknown>) => {
    const response = await report("findings", { findings: [{ ...unknownCookie(), ...finding }] });
    expect(response.status, JSON.stringify(finding)).toBe(400);
  };
  await refused({ subject: "device:x" });
  await refused({ value: "abc" });
  await refused({ where: { path: "/search?q=secret", source: "set_cookie" } });
  await refused({ where: { path: "/a", source: "set_cookie", userAgent: "x" } });
  await refused({ kind: "pixel" });
  expect((await report("findings", { findings: [] })).status).toBe(400);
  expect(
    (await report("findings", { findings: Array.from({ length: 501 }, () => unknownCookie()) }))
      .status,
  ).toBe(400);
  expect((await callAdmin<{ findings: Json[] }>("/findings")).body.findings).toEqual([]);
  const tables = await env.DB.prepare("SELECT * FROM findings").all();
  expect(tables.results).toEqual([]);
});

test("drift reports are stored once per mismatch and counted up", async () => {
  const drift = (count: number, seenAt: string, more: Record<string, unknown> = {}) => ({
    kind: "processed_unmapped",
    method: "POST",
    path: "/api/orders/:id",
    declarations: ["analytics"],
    policyVersion: 1,
    count,
    seenAt,
    ...more,
  });
  const first = at(-50_000);
  const last = at(-2000);
  const sent = await report("drift", {
    reports: [
      drift(1, first),
      drift(2, last),
      drift(1, last, { kind: "route_unmapped", path: "/x" }),
    ],
  });
  expect(sent.status).toBe(202);
  expect(sent.body).toEqual({ accepted: 3 });
  // The same mismatch under another policy version is another report.
  await report("drift", { reports: [drift(7, last, { policyVersion: 2 })] });

  const listed = await callAdmin<{ reports: Json[] }>(`/drift?app=${APP}`);
  expect(listed.body.reports).toHaveLength(3);
  expect(
    listed.body.reports.find(
      (entry) => entry["kind"] === "processed_unmapped" && entry["policyVersion"] === 1,
    ),
  ).toMatchObject({
    app: APP,
    method: "POST",
    path: "/api/orders/:id",
    declarations: ["analytics"],
    count: 3,
    firstSeenAt: first,
    lastSeenAt: last,
  });
  const unmapped = await callAdmin<{ reports: Json[] }>(`/drift?kind=route_unmapped`);
  expect(unmapped.body.reports).toHaveLength(1);
  const key = unmapped.body.reports[0]?.["key"] as string;
  expect((await callAdmin(`/drift/${key}`, { method: "DELETE" })).status).toBe(204);
  expect((await callAdmin<{ reports: Json[] }>(`/drift?app=${APP}`)).body.reports).toHaveLength(2);
  expect((await report("drift", { reports: [drift(1, last, { path: "/a?b=c" })] })).status).toBe(
    400,
  );
});

test("Content-Security-Policy reports are kept and decided against the policy in force", async () => {
  await inForce(APP);
  const receivedAt = at(-500);
  const violations = [
    // A host no declaration covers: unknown.
    {
      directive: "connect-src",
      host: "tracker.unknown.example",
      page: "/pricing",
      enforced: false,
    },
    {
      directive: "connect-src",
      host: "tracker.unknown.example",
      page: "/pricing",
      enforced: false,
    },
    // A script the `analytics` declaration covers, which the party had not allowed: blocked.
    {
      directive: "script-src-elem",
      host: "cdn.analytics.example",
      path: "/tag/v2.js",
      page: "/",
      enforced: true,
    },
    // A host covered by a host pattern.
    { directive: "img-src", host: "px.analytics.example", page: "/", enforced: true },
    // An inline script names nothing to declare: kept as a violation, no finding.
    { directive: "script-src", keyword: "inline", page: "/", enforced: false },
  ];
  const sent = await report("csp-reports", { reports: violations, receivedAt });
  expect(sent.status).toBe(202);
  expect(sent.body).toEqual({ accepted: 5 });
  await report("csp-reports", { reports: [violations[0]], receivedAt: at() });

  const stored = await callAdmin<{ violations: Json[] }>(`/csp-violations?app=${APP}`);
  expect(stored.body.violations).toHaveLength(4);
  expect(
    stored.body.violations.find((entry) => entry["host"] === "tracker.unknown.example"),
  ).toMatchObject({ directive: "connect-src", page: "/pricing", enforced: false, count: 3 });
  expect(stored.body.violations.find((entry) => entry["keyword"] === "inline")).toMatchObject({
    count: 1,
  });

  const findings = (await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}`)).body.findings;
  expect(findings).toHaveLength(3);
  expect(findings.find((entry) => entry["host"] === "tracker.unknown.example")).toMatchObject({
    kind: "host",
    decision: "unknown",
    where: { path: "/pricing", source: "csp", directive: "connect-src" },
    count: 3,
  });
  expect(findings.find((entry) => entry["kind"] === "script")).toMatchObject({
    decision: "blocked",
    name: "/tag/v2.js",
    host: "cdn.analytics.example",
    declaration: "analytics",
    pattern: "cdn.analytics.example/tag/*.js",
  });
  expect(findings.find((entry) => entry["host"] === "px.analytics.example")).toMatchObject({
    kind: "host",
    decision: "blocked",
    declaration: "analytics",
    pattern: "*.analytics.example",
  });
  // Query strings, referrers and samples cannot be sent at all.
  for (const extra of [{ referrer: "https://x.example/" }, { sample: "alert(1)" }]) {
    const refused = await report("csp-reports", {
      reports: [{ ...violations[0], ...extra }],
      receivedAt,
    });
    expect(refused.status).toBe(400);
  }
});

test("reports come from the app's own middleware only, and stay with their app", async () => {
  const body = { findings: [unknownCookie()] };
  expect((await call(`/v1/apps/${APP}/findings`, { body })).status).toBe(401);
  expect((await call(`/v1/apps/${APP}/findings`, { as: APP, body })).status).toBe(403);
  expect((await report("findings", body, OTHER)).status).toBe(403);
  expect((await report("drift", { reports: [] }, OTHER)).status).toBe(403);
  expect((await report("csp-reports", { reports: [], receivedAt: at() }, OTHER)).status).toBe(403);

  await report("findings", body);
  await callJson(`/v1/apps/${OTHER}/findings`, { gate: OTHER, body });
  const mine = await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}`);
  const theirs = await callAdmin<{ findings: Json[] }>(`/findings?app=${OTHER}`);
  expect(mine.body.findings).toHaveLength(1);
  expect(theirs.body.findings).toHaveLength(1);
  // The same thing seen at two apps is two findings.
  expect(mine.body.findings[0]?.["key"]).not.toBe(theirs.body.findings[0]?.["key"]);
  expect(mine.body.findings[0]?.["count"]).toBe(1);
  // Reading them is the administrator's.
  expect((await call("/admin/api/findings", { gate: APP, protocol: null })).status).toBe(401);
});

test("invented reports cannot grow without bound or push real findings off the list", async () => {
  await inForce(APP);
  // What the middleware itself saw: a real finding.
  await report("findings", { findings: [unknownCookie(1, at(-5000))] });
  // Anybody can post Content-Security-Policy reports to the site. Three thousand invented hosts.
  for (let batch = 0; batch < 6; batch += 1) {
    const sent = await report("csp-reports", {
      receivedAt: at(-1000 + batch),
      reports: Array.from({ length: 500 }, (_unused, index) => ({
        directive: "connect-src",
        host: `h${batch}-${index}.attacker.example`,
        page: `/r${batch}/p${index}`,
        enforced: false,
      })),
    });
    expect(sent.status).toBe(202);
  }
  const { MAX_REPORT_ROWS } = await import("../src/reports/intake.ts");
  const count = async (table: string, where = "") =>
    (
      await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE app = ? ${where}`)
        .bind(APP)
        .first<{ n: number }>()
    )?.n;
  // Core keeps a bounded number of distinct rows per app, and per source of findings.
  expect(await count("csp_violations")).toBe(MAX_REPORT_ROWS);
  expect(await count("findings", "AND source = 'csp'")).toBe(MAX_REPORT_ROWS);
  // The middleware's own finding is still there, and is found by its source.
  const own = await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}&source=set_cookie`);
  expect(own.body.findings).toMatchObject([{ name: "_ga", where: { source: "set_cookie" } }]);
  // A row that is known still counts up, and a real finding of another source is still taken.
  await report("csp-reports", {
    receivedAt: at(-10),
    reports: [
      { directive: "connect-src", host: "h0-0.attacker.example", page: "/r0/p0", enforced: false },
    ],
  });
  const known = await env.DB.prepare(
    "SELECT count AS n FROM csp_violations WHERE app = ? AND host = 'h0-0.attacker.example'",
  )
    .bind(APP)
    .first<{ n: number }>();
  expect(known?.n).toBe(2);
  await report("findings", {
    findings: [{ ...unknownCookie(), name: "_new", where: { path: "/", source: "set_cookie" } }],
  });
  expect(await count("findings", "AND source = 'set_cookie'")).toBe(2);

  // An administrator dismisses what browsers reported in one step.
  const dismissed = await callAdmin<{ removed: number }>(`/findings?app=${APP}&source=csp`, {
    method: "DELETE",
  });
  expect(dismissed.body.removed).toBe(MAX_REPORT_ROWS);
  expect(await count("findings")).toBe(2);
  expect((await callAdmin("/findings?source=csp", { method: "DELETE" })).status).toBe(400);
});

test("reports that were not seen for ninety days are removed by the scheduled run", async () => {
  const { runScheduled } = await import("../src/scheduled.ts");
  const day = 86_400_000;
  await report("findings", { findings: [unknownCookie(1, at(-100 * day))] });
  await report("findings", {
    findings: [{ ...unknownCookie(1, at(-10 * day)), name: "_recent" }],
  });
  await report("drift", {
    reports: [
      {
        kind: "route_unmapped",
        method: "GET",
        path: "/old",
        declarations: [],
        policyVersion: null,
        count: 1,
        seenAt: at(-100 * day),
      },
    ],
  });
  await report("csp-reports", {
    receivedAt: at(-100 * day),
    reports: [{ directive: "img-src", host: "old.example", page: "/", enforced: false }],
  });
  const done = await runScheduled(env);
  // The old finding, the finding of the old violation, the drift report and the violation.
  expect(done.reportsPruned).toBe(4);
  const left = await callAdmin<{ findings: Json[] }>(`/findings?app=${APP}`);
  expect(left.body.findings.map((finding) => finding["name"])).toEqual(["_recent"]);
  expect((await callAdmin<{ reports: Json[] }>(`/drift?app=${APP}`)).body.reports).toEqual([]);
});
