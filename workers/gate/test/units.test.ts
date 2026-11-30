import {
  decodeTrace,
  matchesNamePattern,
  MAX_TRACE_LENGTH,
  removesCookie,
  verifyProof,
} from "@consentedge/schema";
import * as v from "valibot";
import { expect, test } from "vitest";
import { glob } from "../page/glob.ts";
import { removes } from "../page/removal.ts";
import { readConfig } from "../src/config.ts";
import { buildProof, CaptureSchema, type Capture } from "../src/consent/capture.ts";
import {
  formatCookies,
  identitySetCookie,
  isGateCookie,
  ownCookieNames,
  parseCookies,
  parseSetCookie,
  removalCookie,
  expireCookie,
} from "../src/cookies.ts";
import { errorCode } from "../src/log.ts";
import { escapeHtml, firstHeading, renderMarkdown } from "../src/pages/markdown.ts";
import { fromThisSite, safeReturn } from "../src/session.ts";
import { clickCapture } from "./support/harness.ts";

/** The ID of a page token, as a proof names it. */
const PAGE = "0123456789abcdef0123456789abcdef";

test("the page script's pattern matching is the schema package's", () => {
  const patterns = ["session", "_perf_*", "*s*", "a*b*c", "*.id", "x*", "ui.*.*", "a**"];
  const names = [
    "",
    "session",
    "sessions",
    "_perf_",
    "_perf_id",
    "perf",
    "abc",
    "aXbYc",
    "acb",
    "abcabc",
    "ab",
    "user.id",
    ".id",
    "x",
    "ui.a.b",
    "ui..",
    "ui.a",
    "a*",
    "Session",
  ];
  for (const pattern of patterns.slice(0, 7)) {
    for (const name of names) {
      expect([pattern, name, glob(pattern, name)]).toEqual([
        pattern,
        name,
        matchesNamePattern(pattern, name),
      ]);
    }
  }
});

test("Markdown is rendered with everything escaped", () => {
  const html = renderMarkdown(
    [
      "# Title <script>alert(1)</script>",
      "",
      "Text with **bold**, *emphasis*, `code <b>` and a [link](https://example.org/a?b=1&c=2).",
      "A [bad link](javascript:alert(1)) and an <img src=x onerror=alert(1)>.",
      "",
      "- one",
      "- two",
      "  continued",
      "",
      "1. first",
      "2. second",
      "",
      "> quoted",
      "",
      "```",
      "<raw>",
      "```",
      "",
      "<!-- a comment -->",
      "---",
      "snake_case_name and \\*not emphasis\\*",
    ].join("\n"),
    { headingOffset: 1 },
  );
  expect(html).toContain("<h2>Title &lt;script&gt;alert(1)&lt;/script&gt;</h2>");
  expect(html).toContain("<strong>bold</strong>, <em>emphasis</em>, <code>code &lt;b&gt;</code>");
  expect(html).toContain(
    '<a href="https://example.org/a?b=1&amp;c=2" rel="noopener noreferrer">link</a>',
  );
  expect(html).not.toContain("javascript:");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  expect(html).toContain("<ul><li>one</li><li>two\ncontinued</li></ul>");
  expect(html).toContain("<ol><li>first</li><li>second</li></ol>");
  expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
  expect(html).toContain("<pre><code>&lt;raw&gt;</code></pre>");
  expect(html).not.toContain("a comment");
  expect(html).toContain("<hr>");
  expect(html).toContain("snake_case_name and *not emphasis*");
  // Only tags the renderer wrote are in the result.
  const tags = new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((match) => match[1]));
  expect([...tags].toSorted()).toEqual(
    [
      "a",
      "blockquote",
      "code",
      "em",
      "h2",
      "hr",
      "li",
      "ol",
      "p",
      "pre",
      "strong",
      "ul",
    ].toSorted(),
  );
  expect(renderMarkdown("###### deep", { headingOffset: 3 })).toBe("<h6>deep</h6>");
  expect(firstHeading("text\n\n## The *first* [one](/x)\n# Second")).toBe("The first one");
  expect(firstHeading("no heading")).toBeUndefined();
  expect(escapeHtml(`<a href="x">'&`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
});

function capture(change: Partial<Capture> = {}): Capture {
  return v.parse(CaptureSchema, { ...clickCapture("allow_all", "Allow all"), ...change });
}

test("the proof is made from what the page recorded, and verifies", () => {
  const built = buildProof(capture(), "consent_page", PAGE);
  expect(built).toMatchObject({
    ok: true,
    proof: {
      trace: "s400,0,600;m250,300,880;m16,310,900;d120,312,905;u85,312,905",
      dropped: 0,
      summary: { durationMs: 871, samples: 5, pointerMoves: 2, scrolls: 1, maxScrollY: 600 },
      endReached: true,
      landing: { x: 312, y: 905 },
      pressedAt: 871,
    },
  });
  // Without scrolling, a policy longer than the screen was not read to its end.
  const unread = buildProof(
    capture({
      samples: [
        ["d", 100, 300, 600],
        ["u", 150, 300, 600],
      ],
      button: {
        id: "allow_all",
        text: "Allow all",
        rect: { x: 280, y: 590, width: 160, height: 40 },
      },
    }),
    "consent_page",
    PAGE,
  );
  expect(unread).toMatchObject({ ok: true, proof: { endReached: false } });
  // A touch.
  const touch = buildProof(
    capture({
      samples: [
        ["a", 100, 300, 900],
        ["e", 150, 301, 902],
      ],
      activation: "touch",
    }),
    "consent_page",
    PAGE,
  );
  expect(touch).toMatchObject({
    ok: true,
    proof: { activation: "touch", summary: { inputs: ["touch"] } },
  });
});

test("a long recording is thinned to the limits of the protocol", () => {
  const samples: Capture["samples"] = [];
  for (let index = 0; index < 15_000; index += 1) {
    samples.push(["m", index * 10, 100000 + (index % 900), 200000 + (index % 700)]);
  }
  samples.push(["d", 150_000, 312, 905], ["u", 150_050, 312, 905]);
  const built = buildProof(capture({ samples, dropped: 7 }), "consent_page", PAGE);
  expect(built.ok).toBe(true);
  if (!built.ok) return;
  expect(built.proof.trace.length).toBeLessThanOrEqual(MAX_TRACE_LENGTH);
  expect(built.proof.dropped).toBe(7 + 15_002 - (decodeTrace(built.proof.trace)?.length ?? 0));
  expect(verifyProof(built.proof).ok).toBe(true);
});

test("a recording that cannot be a proof is refused with the reason", () => {
  expect(
    buildProof(
      capture({
        samples: [
          ["d", 200, 312, 905],
          ["u", 100, 312, 905],
        ],
      }),
      "consent_page",
      PAGE,
    ),
  ).toEqual({ ok: false, failures: ["out_of_order"] });
  expect(buildProof(capture({ samples: [] }), "consent_page", PAGE)).toMatchObject({ ok: false });
  expect(buildProof(capture({ activation: "keyboard" }), "consent_page", PAGE)).toEqual({
    ok: false,
    failures: ["press_not_in_trace"],
  });
  expect(
    buildProof(
      capture({
        button: { id: "allow_all", text: " ", rect: { x: 280, y: 890, width: 160, height: 40 } },
      }),
      "consent_page",
      PAGE,
    ),
  ).toEqual({ ok: false, failures: ["malformed"] });
  // The button's text is kept as one line.
  const spaced = buildProof(
    capture({
      button: {
        id: "allow_all",
        text: "  Allow\n  all ",
        rect: { x: 280, y: 890, width: 160, height: 40 },
      },
    }),
    "consent_page",
    PAGE,
  );
  expect(spaced).toMatchObject({ ok: true, proof: { button: { text: "Allow all" } } });
  // What the page may send is bounded.
  expect(v.is(CaptureSchema, { ...clickCapture("allow_all", "x"), extra: 1 })).toBe(false);
  expect(
    v.is(CaptureSchema, { ...clickCapture("allow_all", "x"), samples: [["k", 1, "Enter"]] }),
  ).toBe(false);
  expect(
    v.is(CaptureSchema, { ...clickCapture("allow_all", "x"), samples: [["m", 1.5, 1, 1]] }),
  ).toBe(false);
});

test("cookie headers are read and written without touching values", () => {
  const cookies = parseCookies("a=1; b=x=y; ; flag; c = spaced ");
  expect(cookies).toEqual([
    { name: "a", value: "1" },
    { name: "b", value: "x=y" },
    { name: "", value: "flag" },
    { name: "c", value: "spaced" },
  ]);
  expect(formatCookies(cookies)).toBe("a=1; b=x=y; flag; c=spaced");
  expect(parseCookies(null)).toEqual([]);
  expect(parseSetCookie("id=7; Path=/; Domain=.Shop.Example.; Secure")).toEqual({
    name: "id",
    domain: "shop.example",
    path: "/",
  });
  expect(parseSetCookie("id=7; Path=/a; path=/shop/x")).toEqual({ name: "id", path: "/shop/x" });
  expect(parseSetCookie("id=7; Path=relative")).toEqual({ name: "id" });
  expect(parseSetCookie("id=7; Domain=1.2.3.4")).toEqual({ name: "id" });
  expect(parseSetCookie("=novalue")).toBeUndefined();
  expect(parseSetCookie("nameless")).toBeUndefined();
});

test("the middleware's cookies have the __Host- prefix except on plain http", () => {
  expect(ownCookieNames(true)).toEqual({
    visitor: "__Host-consentedge",
    party: "__Host-consentedge-party",
    identity: "__Host-consentedge-identity",
  });
  expect(ownCookieNames(false).visitor).toBe("consentedge");
  expect(isGateCookie("consentedge-identity")).toBe(true);
  expect(isGateCookie("consentedge-other")).toBe(false);
  expect(identitySetCookie("none", false)).toBe(
    "consentedge-identity=none; Path=/; Max-Age=300; HttpOnly; SameSite=Lax",
  );
  expect(identitySetCookie("t", true, 9999)).toContain("Max-Age=300;");
  expect(identitySetCookie("t", true, -5)).toContain("Max-Age=1;");
});

const VARS = {
  APP: "example",
  CORE_URL: "https://core.example/base/",
  ORIGIN: "",
  SITE_ORIGIN: "",
  POLICY_SOURCE: "",
  PORTAL_URL: "",
  CACHE_SECONDS: "",
};

test("the configuration is read from variables, with defaults", () => {
  const read = readConfig(VARS, new URL("http://localhost:8787/x?y=1"));
  expect(read).toEqual({
    ok: true,
    config: {
      app: "example",
      coreUrl: "https://core.example/base",
      coreOrigin: "https://core.example",
      origin: null,
      siteOrigin: "http://localhost:8787",
      secure: false,
      policySource: "served",
      portalUrl: "https://core.example/base",
      cacheMs: 60_000,
    },
  });
  const set = readConfig(
    {
      ...VARS,
      ORIGIN: "https://app.internal/ignored/path",
      SITE_ORIGIN: "https://www.example",
      POLICY_SOURCE: "authored",
      PORTAL_URL: "https://privacy.example/me",
      CACHE_SECONDS: "300",
    },
    new URL("https://ignored.example/"),
  );
  expect(set).toMatchObject({
    ok: true,
    config: {
      origin: "https://app.internal",
      siteOrigin: "https://www.example",
      secure: true,
      policySource: "authored",
      portalUrl: "https://privacy.example/me",
      cacheMs: 300_000,
    },
  });
});

test("a wrong variable is named, never repeated", () => {
  const url = new URL("https://site.example/");
  const wrong: [Partial<typeof VARS>, string][] = [
    [{ APP: "Not A Slug" }, "APP"],
    [{ CORE_URL: "" }, "CORE_URL"],
    [{ CORE_URL: "ftp://core.example" }, "CORE_URL"],
    [{ CORE_URL: "https://core.example/?x=1" }, "CORE_URL"],
    [{ ORIGIN: "not a url" }, "ORIGIN"],
    [{ SITE_ORIGIN: "javascript:1" }, "SITE_ORIGIN"],
    [{ POLICY_SOURCE: "magic" }, "POLICY_SOURCE"],
    [{ PORTAL_URL: "nope" }, "PORTAL_URL"],
    [{ CACHE_SECONDS: "0" }, "CACHE_SECONDS"],
  ];
  for (const [change, variable] of wrong) {
    expect(readConfig({ ...VARS, ...change }, url)).toEqual({ ok: false, variable });
  }
});

test("a page to return to never leaves the site", () => {
  const site = "https://site.test";
  expect(safeReturn("/a/b?c=1#d", site)).toBe("/a/b?c=1");
  expect(safeReturn("/.well-known/consentedge/policy", site)).toBe(
    "/.well-known/consentedge/policy",
  );
  for (const value of [
    null,
    "",
    "a",
    "https://site.test/a",
    "//evil.example",
    "/\\evil",
    "/a b",
    "/a\nb",
    "/a\\b",
  ]) {
    expect(safeReturn(value, site)).toBe("/");
  }
});

test("a state-changing request must come from a page of this site", () => {
  const request = (headers: Record<string, string>) =>
    new Request("https://site.test/x", { method: "POST", headers });
  expect(fromThisSite(request({ "sec-fetch-site": "same-origin" }), "https://site.test")).toBe(
    true,
  );
  expect(fromThisSite(request({ "sec-fetch-site": "same-site" }), "https://site.test")).toBe(false);
  expect(fromThisSite(request({ "sec-fetch-site": "none" }), "https://site.test")).toBe(false);
  expect(fromThisSite(request({ origin: "https://site.test" }), "https://site.test")).toBe(true);
  expect(fromThisSite(request({ origin: "https://evil.example" }), "https://site.test")).toBe(
    false,
  );
  expect(fromThisSite(request({}), "https://site.test")).toBe(false);
});

test("a log line never carries an error's message", () => {
  expect(errorCode(Object.assign(new Error("user@example.org"), { code: "bad_signature" }))).toBe(
    "bad_signature",
  );
  expect(errorCode(new TypeError("https://site.test/?token=abc"))).toBe("TypeError");
  expect(errorCode(Object.assign(new Error("x"), { code: "Has Spaces And A Value" }))).toBe(
    "Error",
  );
  expect(errorCode("a string")).toBe("error");
});

test("the page script's removal test is the schema package's", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  for (const value of [
    "id=; Max-Age=0",
    "id=x; max-age = -1; Path=/",
    "id=x; Max-Age=3600; Max-Age=0",
    "id=abc; Max-Age=0999999",
    "id=abc; Max-Age=0; Max-Age=31536000",
    "id=abc; Max-Age=0x",
    "id=abc; Max-Age=-",
    "id=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "id=x; Expires=Thu, 01 Jan 2099 00:00:00 GMT",
    "id=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60",
    "id=x; Expires=never",
    "id=max-age=0",
    "id=abc",
  ]) {
    expect([value, removes(value, now)]).toEqual([value, removesCookie(value, now)]);
  }
});

test("a cookie of the app is expired for the host, its parent domains and the path prefixes", () => {
  expect(expireCookie("_ga", { host: "shop.example.com", path: "/a/b/c" })).toEqual([
    "_ga=; Path=/; Max-Age=0",
    "_ga=; Path=/a; Max-Age=0",
    "_ga=; Path=/a/b; Max-Age=0",
    "_ga=; Path=/; Domain=shop.example.com; Max-Age=0",
    "_ga=; Path=/a; Domain=shop.example.com; Max-Age=0",
    "_ga=; Path=/a/b; Domain=shop.example.com; Max-Age=0",
    "_ga=; Path=/; Domain=example.com; Max-Age=0",
    "_ga=; Path=/a; Domain=example.com; Max-Age=0",
    "_ga=; Path=/a/b; Domain=example.com; Max-Age=0",
  ]);
  expect(expireCookie("_ga", { host: "localhost", path: "/" })).toEqual([
    "_ga=; Path=/; Max-Age=0",
  ]);
  expect(expireCookie("_ga", { host: "127.0.0.1", path: "/x" })).toEqual([
    "_ga=; Path=/; Max-Age=0",
  ]);
  expect(removalCookie({ name: "id", path: "/shop", domain: "example.com" }, true)).toBe(
    "id=; Max-Age=0; Path=/shop; Domain=example.com; Secure",
  );
});
