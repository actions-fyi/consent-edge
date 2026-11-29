import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  asHash,
  ENTITLEMENTS_HEADER,
  hashCanonical,
  hashHex,
  HashSchema,
  hashString,
  isHash,
  isProblem,
  isSupportedProtocol,
  isTimestamp,
  problem,
  PROBLEM_CODES,
  PROBLEM_CONTENT_TYPE,
  problemCode,
  ProblemSchema,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  sha256Hex,
  TimestampSchema,
  timestampMs,
  toTimestamp,
} from "../src/index.ts";

describe("protocol version (§1, §11)", () => {
  test("constants", () => {
    expect(PROTOCOL_VERSION).toBe(0);
    expect(PROTOCOL_HEADER).toBe("Consentedge-Protocol");
    expect(ENTITLEMENTS_HEADER).toBe("Consentedge-Entitlements");
  });

  test("only version 0 is supported, and the header is required", () => {
    expect(isSupportedProtocol("0")).toBe(true);
    expect(isSupportedProtocol("1")).toBe(false);
    expect(isSupportedProtocol("")).toBe(false);
    expect(isSupportedProtocol(null)).toBe(false);
    expect(isSupportedProtocol(undefined)).toBe(false);
  });
});

describe("hashes (§1)", () => {
  test("sha256Hex of known inputs (FIPS 180-4 examples)", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await sha256Hex(new Uint8Array([0x61, 0x62, 0x63]))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("strings are hashed as UTF-8", async () => {
    expect(await sha256Hex("€")).toBe(await sha256Hex(new Uint8Array([0xe2, 0x82, 0xac])));
  });

  test("hashString and hashCanonical write sha256:<hex>", async () => {
    expect(await hashString("")).toBe(
      "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(await hashCanonical({})).toBe(
      "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    );
    expect(await hashCanonical({ b: 1, a: [true, null] })).toBe(
      await hashString('{"a":[true,null],"b":1}'),
    );
  });

  test("hashCanonical does not depend on key order", async () => {
    expect(await hashCanonical({ a: 1, b: { c: 2, d: 3 } })).toBe(
      await hashCanonical({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });

  test("the schema accepts only sha256: and 64 lowercase hex digits", () => {
    const good = `sha256:${"0123456789abcdef".repeat(4)}`;
    expect(v.is(HashSchema, good)).toBe(true);
    expect(isHash(good)).toBe(true);
    expect(hashHex(asHash(good))).toBe("0123456789abcdef".repeat(4));
    for (const bad of [
      good.toUpperCase(),
      `sha256:${"A".repeat(64)}`,
      `sha256:${"a".repeat(63)}`,
      `sha256:${"a".repeat(65)}`,
      `sha512:${"a".repeat(64)}`,
      "a".repeat(64),
      "sha256:9f2c…",
      "",
    ]) {
      expect(v.is(HashSchema, bad), bad).toBe(false);
      expect(isHash(bad), bad).toBe(false);
    }
    expect(isHash(42)).toBe(false);
    expect(() => asHash("nope")).toThrow(TypeError);
  });
});

describe("timestamps (§1)", () => {
  test("accepts RFC 3339 UTC with milliseconds", () => {
    expect(v.is(TimestampSchema, "2026-11-28T17:00:00.000Z")).toBe(true);
    expect(isTimestamp("2024-02-29T23:59:59.999Z")).toBe(true);
  });

  test.each([
    "2026-11-28T17:00:00Z",
    "2026-11-28T17:00:00.00Z",
    "2026-11-28T17:00:00.0000Z",
    "2026-11-28T17:00:00.000+00:00",
    "2026-11-28T18:00:00.000+01:00",
    "2026-11-28t17:00:00.000z",
    "2026-11-28 17:00:00.000Z",
    "2026-02-30T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z",
    "2026-11-28T24:00:00.000Z",
    "2026-11-28",
    "",
  ])("rejects %s", (value) => {
    expect(v.is(TimestampSchema, value)).toBe(false);
  });

  test("rejects values that are not strings", () => {
    expect(isTimestamp(0)).toBe(false);
    expect(isTimestamp(new Date())).toBe(false);
  });

  test("round trip", () => {
    const timestamp = toTimestamp(Date.UTC(2026, 10, 28, 17, 0, 0, 5));
    expect(timestamp).toBe("2026-11-28T17:00:00.005Z");
    expect(timestampMs(timestamp)).toBe(Date.UTC(2026, 10, 28, 17, 0, 0, 5));
    expect(toTimestamp(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
    expect(() => timestampMs("2026-11-28")).toThrow(TypeError);
  });

  test("string order is time order", () => {
    const times = [5, 1_000_000, 0, 86_400_000 * 400, 999].map((ms) => toTimestamp(ms));
    expect(times.toSorted()).toEqual(times.toSorted((a, b) => timestampMs(a) - timestampMs(b)));
  });
});

describe("problems (§1, RFC 9457)", () => {
  test("content type", () => {
    expect(PROBLEM_CONTENT_TYPE).toBe("application/problem+json");
  });

  test("builds a problem from a code with its defaults", () => {
    expect(problem("not_found")).toEqual({
      type: "urn:consentedge:problem:not_found",
      title: "Not found",
      status: 404,
    });
  });

  test("detail, instance, overrides and extensions", () => {
    const built = problem("invalid_manifest", {
      detail: "Purpose example/x is declared twice",
      instance: "/v1/apps/example/manifests",
      status: 400,
      title: "Bad manifest",
      extensions: { issues: [{ path: "purposes.1.id" }], type: "ignored" },
    });
    expect(built).toEqual({
      type: "urn:consentedge:problem:invalid_manifest",
      title: "Bad manifest",
      status: 400,
      detail: "Purpose example/x is declared twice",
      instance: "/v1/apps/example/manifests",
      issues: [{ path: "purposes.1.id" }],
    });
  });

  test("every code builds a valid problem and maps back", () => {
    for (const code of PROBLEM_CODES) {
      const built = problem(code);
      expect(v.is(ProblemSchema, built)).toBe(true);
      expect(isProblem(built)).toBe(true);
      expect(problemCode(built)).toBe(code);
      expect(built.status).toBeGreaterThanOrEqual(400);
    }
  });

  test("problemCode of foreign types is undefined", () => {
    expect(problemCode("about:blank")).toBeUndefined();
    expect(problemCode("urn:consentedge:problem:nope")).toBeUndefined();
  });

  test("isProblem rejects other shapes", () => {
    expect(isProblem({ title: "x", status: 400 })).toBe(false);
    expect(isProblem({ type: "about:blank", title: "x", status: 99 })).toBe(false);
    expect(isProblem(null)).toBe(false);
  });
});
