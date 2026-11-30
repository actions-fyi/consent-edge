import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  computeCsp,
  cookieDecision,
  expiryScope,
  removesCookie,
  cspFinding,
  CspViolationSchema,
  DriftReportSchema,
  findingHost,
  findingKey,
  FindingSchema,
  hostDecision,
  parseCspReport,
  scriptDecision,
  storageDecision,
  type EnforcedDeclaration,
  type Finding,
} from "../src/index.ts";
import { at } from "./fixtures.ts";

const DECLARATIONS: EnforcedDeclaration[] = [
  {
    id: "account",
    cookies: ["session", "csrf_*"],
    storage: ["app.*"],
    scripts: ["/assets/*.js"],
    hosts: ["api.example"],
  },
  {
    id: "perf",
    cookies: ["_perf_*"],
    storage: ["perf.*"],
    scripts: ["cdn.analytics.example/tag/*.js"],
    hosts: ["*.analytics.example"],
  },
  {
    id: "ads",
    cookies: ["_perf_ads", "_ad*"],
    storage: ["ad.*", "perf.ads"],
    scripts: ["*.ads.example"],
    hosts: ["*.ads.example", "pixel.ads.example"],
  },
];
const PAGE = "https://www.example/shop";

describe("cookie and storage decisions (§12)", () => {
  test("a name is allowed by a declaration the party consented to", () => {
    expect(cookieDecision("session", DECLARATIONS, ["account"])).toEqual({
      decision: "allowed",
      declaration: "account",
      pattern: "session",
    });
    expect(cookieDecision("_perf_1", DECLARATIONS, ["account", "perf"])).toEqual({
      decision: "allowed",
      declaration: "perf",
      pattern: "_perf_*",
    });
    expect(storageDecision("perf.last", DECLARATIONS, ["perf"])).toMatchObject({
      decision: "allowed",
    });
  });

  test("a declared name without consent is blocked, and says which declaration would allow it", () => {
    expect(cookieDecision("_perf_1", DECLARATIONS, ["account"])).toEqual({
      decision: "blocked",
      declaration: "perf",
      pattern: "_perf_*",
    });
    expect(storageDecision("ad.id", DECLARATIONS, [])).toEqual({
      decision: "blocked",
      declaration: "ads",
      pattern: "ad.*",
    });
  });

  test("an undeclared name is unknown: blocked and flagged", () => {
    expect(cookieDecision("_ga", DECLARATIONS, ["account", "perf", "ads"])).toEqual({
      decision: "unknown",
    });
    expect(storageDecision("session", DECLARATIONS, ["account"])).toEqual({ decision: "unknown" });
    expect(cookieDecision("Session", DECLARATIONS, ["account"])).toEqual({ decision: "unknown" });
  });

  test("where several declarations match, any consented one allows; the most specific is named", () => {
    expect(cookieDecision("_perf_ads", DECLARATIONS, ["perf"])).toEqual({
      decision: "allowed",
      declaration: "perf",
      pattern: "_perf_*",
    });
    expect(cookieDecision("_perf_ads", DECLARATIONS, ["perf", "ads"])).toEqual({
      decision: "allowed",
      declaration: "ads",
      pattern: "_perf_ads",
    });
    expect(cookieDecision("_perf_ads", DECLARATIONS, [])).toEqual({
      decision: "blocked",
      declaration: "ads",
      pattern: "_perf_ads",
    });
  });

  test("the middleware's own cookies are never decided by declarations", () => {
    expect(cookieDecision("__Host-consentedge", DECLARATIONS, [])).toEqual({ decision: "own" });
    expect(cookieDecision("consentedge-party", [], [])).toEqual({ decision: "own" });
    expect(storageDecision("consentedge", DECLARATIONS, [])).toEqual({ decision: "unknown" });
  });
});

describe("script and host decisions (§12)", () => {
  test("a script tag is decided by its source", () => {
    expect(scriptDecision({ src: "/assets/app.js?v=3" }, PAGE, DECLARATIONS, ["account"])).toEqual({
      decision: "allowed",
      declaration: "account",
      pattern: "/assets/*.js",
    });
    const tag = { src: "https://cdn.analytics.example/tag/a.js" };
    expect(scriptDecision(tag, PAGE, DECLARATIONS, ["account", "perf"])).toMatchObject({
      decision: "allowed",
      declaration: "perf",
    });
    expect(scriptDecision(tag, PAGE, DECLARATIONS, ["account"])).toMatchObject({
      decision: "blocked",
      declaration: "perf",
    });
    expect(
      scriptDecision({ src: "https://cdn.analytics.example/other.js" }, PAGE, DECLARATIONS, [
        "perf",
      ]),
    ).toEqual({
      decision: "unknown",
    });
    expect(
      scriptDecision({ src: "https://evil.test/x.js" }, PAGE, DECLARATIONS, [
        "account",
        "perf",
        "ads",
      ]),
    ).toEqual({
      decision: "unknown",
    });
    expect(
      scriptDecision({ src: "data:text/javascript,1" }, PAGE, DECLARATIONS, ["account"]),
    ).toEqual({
      decision: "unknown",
    });
  });

  test("an inline script belongs to the page, unless it names a declaration", () => {
    expect(scriptDecision({}, PAGE, DECLARATIONS, [])).toEqual({ decision: "allowed" });
    expect(scriptDecision({ declaration: "perf" }, PAGE, DECLARATIONS, [])).toEqual({
      decision: "blocked",
      declaration: "perf",
    });
    expect(scriptDecision({ declaration: "perf" }, PAGE, DECLARATIONS, ["perf"])).toEqual({
      decision: "allowed",
      declaration: "perf",
    });
    expect(
      scriptDecision({ src: "/assets/app.js", declaration: "perf" }, PAGE, DECLARATIONS, [
        "account",
      ]).decision,
    ).toBe("blocked");
  });

  test("a host is allowed by a host pattern or by the host of a script pattern", () => {
    expect(hostDecision("api.example", DECLARATIONS, ["account"])).toMatchObject({
      decision: "allowed",
    });
    expect(hostDecision("eu.analytics.example:443", DECLARATIONS, ["perf"])).toEqual({
      decision: "allowed",
      declaration: "perf",
      pattern: "*.analytics.example",
    });
    expect(hostDecision("cdn.analytics.example", DECLARATIONS, ["perf"])).toEqual({
      decision: "allowed",
      declaration: "perf",
      pattern: "cdn.analytics.example",
    });
    expect(hostDecision("pixel.ads.example", DECLARATIONS, ["ads"]).pattern).toBe(
      "pixel.ads.example",
    );
    expect(hostDecision("pixel.ads.example", DECLARATIONS, [])).toMatchObject({
      decision: "blocked",
      declaration: "ads",
    });
    expect(hostDecision("tracker.test", DECLARATIONS, ["account", "perf", "ads"])).toEqual({
      decision: "unknown",
    });
    expect(hostDecision("10.0.0.1", DECLARATIONS, ["account"])).toEqual({ decision: "unknown" });
  });
});

describe("expiry (§12)", () => {
  test("expires what only declarations the party is not entitled to cover", () => {
    const scope = expiryScope({
      declarations: DECLARATIONS,
      entitled: ["account", "perf"],
      cookies: [
        "session",
        "_perf_1",
        "_perf_ads",
        "_adroll",
        "_ga",
        "__Host-consentedge",
        "consentedge_tracker",
        "_adroll",
      ],
      storage: ["ad.id", "perf.ads", "perf.last", "app.theme", "other"],
    });
    expect(scope).toEqual({
      // `_ga` and `consentedge_tracker` are covered by nothing: flagged, not expired here.
      cookies: ["_adroll"],
      storage: ["ad.id"],
      patterns: { cookies: ["_ad*", "_perf_ads"], storage: ["ad.*", "perf.ads"] },
    });
  });

  test("it does not matter why the party is not entitled", () => {
    // Declined after a grant, a lost dependency, expired, outdated, refused by the signal: the
    // input is the same, the entitlements.
    const scope = expiryScope({
      declarations: DECLARATIONS,
      entitled: ["account"],
      cookies: ["session", "csrf_1", "_perf_1", "_perf_ads", "_adroll"],
      storage: ["app.theme", "perf.last", "perf.ads"],
    });
    expect(scope.cookies).toEqual(["_adroll", "_perf_1", "_perf_ads"]);
    expect(scope.storage).toEqual(["perf.ads", "perf.last"]);
  });

  test("without names it still gives the patterns for the page script", () => {
    expect(expiryScope({ declarations: DECLARATIONS, entitled: ["account", "ads"] })).toEqual({
      cookies: [],
      storage: [],
      patterns: { cookies: ["_perf_*"], storage: ["perf.*"] },
    });
  });
});

describe("removing a cookie (§12)", () => {
  const NOW = Date.parse("2026-11-30T12:00:00Z");
  test("the last Max-Age decides, then the last Expires", () => {
    for (const value of [
      "id=; Max-Age=0",
      "id=x; max-age = -1; Path=/",
      "id=x; Max-Age=3600; Max-Age=0",
      "id=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "id=x; Expires=Thu, 01 Jan 2099 00:00:00 GMT; Max-Age=0",
    ]) {
      expect(removesCookie(value, NOW), value).toBe(true);
    }
  });

  test("a value that sets a cookie is not a removal, however it is dressed", () => {
    for (const value of [
      "id=abc",
      "id=abc; Max-Age=0999999",
      "id=abc; Max-Age=0; Max-Age=31536000",
      "id=abc; Max-Age=0x",
      "id=abc; Max-Age=-",
      "id=abc; Max-Age=0.5",
      "id=abc; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60",
      "id=abc; Expires=Thu, 01 Jan 2099 00:00:00 GMT",
      "id=abc; Expires=never",
      "id=max-age=0",
    ]) {
      expect(removesCookie(value, NOW), value).toBe(false);
    }
  });
});

describe("Content-Security-Policy (§12)", () => {
  const reportUri = "/.well-known/consentedge/csp-report";

  test("is computed from the consent state; a site starts in report-only mode", () => {
    const csp = computeCsp({
      declarations: DECLARATIONS,
      entitled: ["account", "perf"],
      mode: "report-only",
      reportUri,
    });
    expect(csp).toEqual({
      headers: [
        [
          "Content-Security-Policy-Report-Only",
          "default-src 'self' data: blob: *.analytics.example api.example cdn.analytics.example; " +
            "script-src 'self' 'unsafe-inline' cdn.analytics.example; " +
            "style-src 'self' 'unsafe-inline' *.analytics.example api.example cdn.analytics.example; " +
            "report-uri /.well-known/consentedge/csp-report; report-to consentedge",
        ],
        ["Reporting-Endpoints", 'consentedge="/.well-known/consentedge/csp-report"'],
      ],
      hosts: ["*.analytics.example", "api.example"],
      scriptHosts: ["cdn.analytics.example"],
    });
  });

  test("enforcing mode uses the enforcing header; a nonce replaces unsafe-inline", () => {
    const csp = computeCsp({
      declarations: DECLARATIONS,
      entitled: ["account"],
      mode: "enforce",
      reportUri,
      nonce: "c2VjcmV0LW5vbmNlLTEyMw==",
    });
    expect(csp.headers[0]).toEqual([
      "Content-Security-Policy",
      "default-src 'self' data: blob: api.example; " +
        "script-src 'self' 'nonce-c2VjcmV0LW5vbmNlLTEyMw=='; " +
        "style-src 'self' 'unsafe-inline' api.example; " +
        "report-uri /.well-known/consentedge/csp-report; report-to consentedge",
    ]);
  });

  test("hosts of declarations without consent are not in the policy", () => {
    const none = computeCsp({
      declarations: DECLARATIONS,
      entitled: [],
      mode: "enforce",
      reportUri,
    });
    expect(none.headers[0]?.[1]).toBe(
      "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "report-uri /.well-known/consentedge/csp-report; report-to consentedge",
    );
    const all = computeCsp({
      declarations: DECLARATIONS,
      entitled: ["ads", "perf", "account"],
      mode: "enforce",
      reportUri,
    });
    expect(all.scriptHosts).toEqual(["*.ads.example", "cdn.analytics.example"]);
    expect(all.hosts).toEqual([
      "*.ads.example",
      "*.analytics.example",
      "api.example",
      "pixel.ads.example",
    ]);
  });

  test("equal states give equal headers, whatever the order", () => {
    const a = computeCsp({
      declarations: DECLARATIONS,
      entitled: ["perf", "account"],
      mode: "enforce",
      reportUri,
    });
    const b = computeCsp({
      declarations: DECLARATIONS.toReversed(),
      entitled: ["account", "perf"],
      mode: "enforce",
      reportUri,
    });
    expect(a).toEqual(b);
  });

  test("a value that would break out of the header is refused", () => {
    const input = { declarations: DECLARATIONS, entitled: [], mode: "enforce" as const, reportUri };
    expect(() => computeCsp({ ...input, nonce: "x'; script-src *" })).toThrow(TypeError);
    expect(() => computeCsp({ ...input, reportUri: "/r; script-src *" })).toThrow(TypeError);
  });
});

describe("CSP report intake (§12)", () => {
  const legacy = {
    "csp-report": {
      "document-uri": "https://www.example/shop/cart?step=2&email=a%40b.test",
      referrer: "https://www.example/login?token=secret",
      "violated-directive": "script-src-elem",
      "effective-directive": "script-src-elem",
      "blocked-uri": "https://cdn.tracker.test/t.js?uid=42",
      disposition: "report",
      "script-sample": "alert(1)",
    },
  };
  const modern = [
    {
      type: "csp-violation",
      url: "https://www.example/shop",
      user_agent: "Mozilla/5.0",
      body: {
        documentURL: "https://www.example/shop?q=1",
        effectiveDirective: "connect-src",
        blockedURL: "wss://live.tracker.test/socket",
        disposition: "enforce",
      },
    },
    { type: "deprecation", body: {} },
    {
      type: "csp-violation",
      body: {
        documentURL: "https://www.example/",
        effectiveDirective: "script-src-elem",
        blockedURL: "inline",
      },
    },
    {
      type: "csp-violation",
      body: {
        documentURL: "https://www.example/",
        effectiveDirective: "img-src",
        blockedURL: "data",
      },
    },
  ];

  test("both report forms are normalised: no query, no referrer, no sample, no user agent", () => {
    const [violation] = parseCspReport(legacy);
    expect(violation).toEqual({
      directive: "script-src-elem",
      host: "cdn.tracker.test",
      path: "/t.js",
      page: "/shop/cart",
      enforced: false,
    });
    expect(parseCspReport(modern)).toEqual([
      { directive: "connect-src", host: "live.tracker.test", page: "/shop", enforced: true },
      { directive: "script-src-elem", keyword: "inline", page: "/", enforced: true },
      { directive: "img-src", keyword: "data", page: "/", enforced: true },
    ]);
    const kept = JSON.stringify([...parseCspReport(legacy), ...parseCspReport(modern)]);
    for (const secret of ["secret", "email", "uid=42", "alert", "Mozilla", "q=1"]) {
      expect(kept).not.toContain(secret);
    }
    for (const entry of [...parseCspReport(legacy), ...parseCspReport(modern)]) {
      expect(v.is(CspViolationSchema, entry)).toBe(true);
    }
  });

  test("anything else is skipped", () => {
    for (const body of [
      null,
      1,
      "x",
      {},
      [],
      { "csp-report": "x" },
      { "csp-report": {} },
      [{ type: "csp-violation" }],
      { "csp-report": { "document-uri": "about:blank", "violated-directive": "script-src" } },
    ]) {
      expect(parseCspReport(body)).toEqual([]);
    }
  });

  test("a violation with a host becomes a finding", () => {
    const [script] = parseCspReport(legacy);
    const [connect, inline] = parseCspReport(modern);
    if (!script || !connect || !inline) throw new Error("No violations");
    const finding = cspFinding(script, at(0));
    expect(finding).toEqual({
      kind: "script",
      decision: "unknown",
      name: "/t.js",
      host: "cdn.tracker.test",
      where: { path: "/shop/cart", source: "csp", directive: "script-src-elem" },
      count: 1,
      seenAt: at(0),
    });
    expect(v.is(FindingSchema, finding)).toBe(true);
    expect(
      cspFinding(connect, at(0), { declaration: "ads", pattern: "*.tracker.test" }),
    ).toMatchObject({
      kind: "host",
      decision: "blocked",
      declaration: "ads",
      pattern: "*.tracker.test",
      host: "live.tracker.test",
    });
    expect(cspFinding(inline, at(0))).toBeUndefined();
  });
});

describe("findings (§12)", () => {
  const finding: Finding = {
    kind: "cookie",
    decision: "unknown",
    name: "_ga",
    where: { path: "/shop/:id", source: "set_cookie" },
    count: 3,
    seenAt: at(0),
  };

  test("carry kind, name or pattern, host and where seen", () => {
    expect(v.is(FindingSchema, finding)).toBe(true);
    expect(
      v.is(FindingSchema, {
        kind: "storage",
        decision: "blocked",
        name: "perf.last",
        pattern: "perf.*",
        declaration: "perf",
        where: { path: "/", source: "local_storage" },
        count: 1,
        seenAt: at(0),
      }),
    ).toBe(true);
    const { name: _name, ...unnamed } = finding;
    expect(
      v.is(FindingSchema, {
        ...unnamed,
        kind: "host",
        host: "tracker.test",
        where: { path: "/", source: "csp", directive: "connect-src" },
      }),
    ).toBe(true);
  });

  test.each<[string, Record<string, unknown>]>([
    ["a value", { value: "GA1.2.3" }],
    ["a party", { subject: "device:x" }],
    ["an IP address", { ip: "203.0.113.7" }],
    ["a query string", { where: { path: "/shop?email=a", source: "set_cookie" } }],
    ["a full URL as host", { host: "https://tracker.test/x" }],
    ["an unknown kind", { kind: "pixel" }],
    ["an allowed decision", { decision: "allowed" }],
    ["a count of zero", { count: 0 }],
  ])("a finding cannot carry %s", (_name, change) => {
    expect(v.is(FindingSchema, { ...finding, ...change })).toBe(false);
  });

  test("the same thing seen again has the same key", () => {
    const { count: _count, seenAt: _seenAt, ...rest } = finding;
    expect(findingKey(rest)).toBe(findingKey(finding));
    expect(findingKey({ ...rest, name: "_gid" })).not.toBe(findingKey(rest));
    expect(findingKey({ ...rest, where: { ...rest.where, path: "/" } })).not.toBe(findingKey(rest));
    expect(findingHost("https://CDN.Tracker.test:8443/a.js?x=1")).toBe("cdn.tracker.test");
    expect(findingHost("tracker.test")).toBe("tracker.test");
    expect(findingHost("https://10.0.0.1/")).toBeUndefined();
  });

  test("drift seen at run time", () => {
    const report = {
      kind: "processed_unmapped",
      method: "POST",
      path: "/api/items/:id",
      declarations: ["ads"],
      policyVersion: 3,
      count: 1,
      seenAt: at(0),
    };
    expect(v.is(DriftReportSchema, report)).toBe(true);
    expect(
      v.is(DriftReportSchema, {
        ...report,
        kind: "route_unmapped",
        declarations: [],
        policyVersion: null,
      }),
    ).toBe(true);
    expect(v.is(DriftReportSchema, { ...report, path: "/api/items/7?token=x" })).toBe(false);
    expect(v.is(DriftReportSchema, { ...report, subject: "person:example/1" })).toBe(false);
    expect(v.is(DriftReportSchema, { ...report, method: "post" })).toBe(false);
  });
});
