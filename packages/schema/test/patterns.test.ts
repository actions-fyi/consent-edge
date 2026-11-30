import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  HostPatternSchema,
  hostPatternProblem,
  isHostPattern,
  isNamePattern,
  isScriptPattern,
  matchesHostPattern,
  matchesNamePattern,
  matchesScriptPattern,
  NamePatternSchema,
  namePatternProblem,
  namePatternSpecificity,
  normalizeHost,
  parseScriptPattern,
  ScriptPatternSchema,
  scriptSource,
} from "../src/index.ts";

describe("name patterns (§3)", () => {
  test.each(["session", "_perf_*", "*_id", "a*b*c", "__Host-x", "perf.*", "a=b"])(
    "accepts %s",
    (pattern) => {
      expect(namePatternProblem(pattern)).toBeNull();
      expect(v.is(NamePatternSchema, pattern)).toBe(true);
    },
  );

  test.each(["", "*", "**", "a**b", "a b", "a,b", "ä", "x".repeat(129), "a\tb"])(
    "rejects %j",
    (pattern) => {
      expect(isNamePattern(pattern)).toBe(false);
    },
  );

  test.each<[string, string, boolean]>([
    ["session", "session", true],
    ["session", "Session", false],
    ["session", "session2", false],
    ["_perf_*", "_perf_", true],
    ["_perf_*", "_perf_abc", true],
    ["_perf_*", "x_perf_abc", false],
    ["*_id", "user_id", true],
    ["*_id", "_id", true],
    ["*_id", "user_idx", false],
    ["a*b*c", "abc", true],
    ["a*b*c", "aXbYc", true],
    ["a*b*c", "aXcYb", false],
    ["a*a", "a", false],
    ["a*a", "aa", true],
    ["a*bc*c", "abcc", true],
    ["a*bc*c", "abc", false],
    ["_perf_*", "_perf_ä b,c", true],
    ["a*", "A", false],
  ])("%s against %j is %s", (pattern, name, expected) => {
    expect(matchesNamePattern(pattern, name)).toBe(expected);
  });

  test("a malformed pattern is refused, not matched", () => {
    expect(() => matchesNamePattern("*", "anything")).toThrow(TypeError);
  });

  test("specificity counts the characters that are not wildcards", () => {
    expect(namePatternSpecificity("_perf_*")).toBe(6);
    expect(namePatternSpecificity("a*b*c")).toBe(3);
  });
});

describe("host patterns (§3)", () => {
  test.each(["example.com", "api.example.com", "*.example.com", "localhost", "a-b.example"])(
    "accepts %s",
    (pattern) => {
      expect(hostPatternProblem(pattern)).toBeNull();
      expect(v.is(HostPatternSchema, pattern)).toBe(true);
    },
  );

  test.each([
    "",
    "*",
    "*.",
    "*.*.example.com",
    "api.*.example.com",
    "example.*",
    "Example.com",
    "https://example.com",
    "example.com/path",
    "example.com:443",
    "192.168.0.1",
    "-a.example",
    "a..example",
    `${"a".repeat(64)}.example`,
  ])("rejects %j", (pattern) => {
    expect(isHostPattern(pattern)).toBe(false);
  });

  test.each<[string, string, boolean]>([
    ["api.example.com", "api.example.com", true],
    ["api.example.com", "API.Example.COM", true],
    ["api.example.com", "api.example.com.", true],
    ["api.example.com", "api.example.com:8443", true],
    ["api.example.com", "x.api.example.com", false],
    ["api.example.com", "example.com", false],
    ["*.example.com", "a.example.com", true],
    ["*.example.com", "a.b.example.com", true],
    ["*.example.com", "example.com", false],
    ["*.example.com", "badexample.com", false],
    ["*.example.com", "example.com.evil.test", false],
    ["*.example.com", "192.168.0.1", false],
    ["*.example.com", "[::1]", false],
    ["*.example.com", "", false],
  ])("%s against %j is %s", (pattern, host, expected) => {
    expect(matchesHostPattern(pattern, host)).toBe(expected);
  });

  test("a host is normalised before it is compared", () => {
    expect(normalizeHost(" CDN.Example.com:443 ")).toBe("cdn.example.com");
    expect(normalizeHost("example.com.")).toBe("example.com");
    expect(normalizeHost("10.0.0.1")).toBeUndefined();
    expect(normalizeHost("[2001:db8::1]:443")).toBeUndefined();
    expect(normalizeHost("exa mple.com")).toBeUndefined();
  });
});

describe("script patterns (§3)", () => {
  test("the three forms", () => {
    expect(parseScriptPattern("cdn.example.com")).toEqual({ host: "cdn.example.com", path: null });
    expect(parseScriptPattern("*.example.com/tags/*.js")).toEqual({
      host: "*.example.com",
      path: "/tags/*.js",
    });
    expect(parseScriptPattern("/assets/perf-*.js")).toEqual({
      host: null,
      path: "/assets/perf-*.js",
    });
    expect(v.is(ScriptPatternSchema, "/assets/perf-*.js")).toBe(true);
  });

  test.each(["", "https://cdn.example.com/a.js", "cdn.example.com/a.js?x=1", "/a b.js", "*"])(
    "rejects %j",
    (pattern) => {
      expect(isScriptPattern(pattern)).toBe(false);
    },
  );

  test("the source of a script: own origin or another host, without query", () => {
    const page = "https://www.example/shop/cart?step=2";
    expect(scriptSource("/assets/app.js?v=3", page)).toEqual({
      host: null,
      path: "/assets/app.js",
    });
    expect(scriptSource("app.js", page)).toEqual({ host: null, path: "/shop/app.js" });
    expect(scriptSource("https://CDN.vendor.test/tag/a.js#x", page)).toEqual({
      host: "cdn.vendor.test",
      path: "/tag/a.js",
    });
    expect(scriptSource("//cdn.vendor.test/a.js", page)).toEqual({
      host: "cdn.vendor.test",
      path: "/a.js",
    });
    expect(scriptSource("https://www.example:8443/a.js", page)?.host).toBe("www.example");
    expect(scriptSource("data:text/javascript,alert(1)", page)).toBeUndefined();
    expect(scriptSource("a.js", "not a url")).toBeUndefined();
  });

  test.each<[string, string | null, string, boolean]>([
    ["cdn.vendor.test", "cdn.vendor.test", "/any/thing.js", true],
    ["cdn.vendor.test", "other.vendor.test", "/a.js", false],
    ["cdn.vendor.test", null, "/a.js", false],
    ["*.vendor.test/tag/*.js", "cdn.vendor.test", "/tag/a.js", true],
    ["*.vendor.test/tag/*.js", "cdn.vendor.test", "/tag/sub/a.js", true],
    ["*.vendor.test/tag/*.js", "cdn.vendor.test", "/other/a.js", false],
    ["*.vendor.test/tag/*.js", "cdn.vendor.test", "/tag/a.mjs", false],
    ["/assets/perf-*.js", null, "/assets/perf-1.js", true],
    ["/assets/perf-*.js", null, "/assets/app.js", false],
    ["/assets/perf-*.js", "cdn.vendor.test", "/assets/perf-1.js", false],
  ])("%s against %j %s is %s", (pattern, host, path, expected) => {
    expect(matchesScriptPattern(pattern, { host, path })).toBe(expected);
  });
});
