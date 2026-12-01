import { expect, test } from "vitest";
import { readConfig } from "../src/config.ts";
import { isAcceptableJwksUrl } from "../src/auth/jwks-cache.ts";

const base = {
  CORE_ORIGIN: "",
  SKEW_WINDOW_SECONDS: "300",
  JWKS_CACHE_TTL_SECONDS: "300",
};

test("the origin defaults to the request's, and a configured one wins", () => {
  expect(readConfig(base, "https://core.example/v1/sync/root?x=1").origin).toBe(
    "https://core.example",
  );
  expect(
    readConfig({ ...base, CORE_ORIGIN: " https://consent.example.org/ " }, "https://x.example/")
      .origin,
  ).toBe("https://consent.example.org");
});

test("durations come from variables, within bounds, with defaults", () => {
  expect(readConfig(base, "https://core.example/")).toMatchObject({
    skewWindowMs: 300_000,
    jwksCacheTtlSec: 300,
  });
  const odd = readConfig(
    {
      ...base,
      SKEW_WINDOW_SECONDS: "not a number",
      JWKS_CACHE_TTL_SECONDS: "999999999",
    },
    "https://core.example/",
  );
  expect(odd).toMatchObject({
    skewWindowMs: 300_000,
    jwksCacheTtlSec: 86_400,
  });
  expect(
    readConfig({ ...base, SKEW_WINDOW_SECONDS: "0" }, "https://core.example/").skewWindowMs,
  ).toBe(0);
});

test("the shortest validity is a day unless the deployment names another", () => {
  expect(readConfig(base, "https://core.example/").minValiditySec).toBe(86_400);
  const of = (value: string) =>
    readConfig({ ...base, MIN_VALIDITY_SECONDS: value }, "https://core.example/").minValiditySec;
  expect(of("")).toBe(86_400);
  expect(of("60")).toBe(60);
  // Never nothing: a consent that lasts no time is no consent.
  expect(of("0")).toBe(1);
  expect(of("soon")).toBe(86_400);
});

test("key sets are loaded over HTTPS, or HTTP on the local machine", () => {
  expect(isAcceptableJwksUrl("https://app.example/.well-known/jwks.json")).toBe(true);
  expect(isAcceptableJwksUrl("http://localhost:8787/.well-known/jwks.json")).toBe(true);
  expect(isAcceptableJwksUrl("http://127.0.0.1/.well-known/jwks.json")).toBe(true);
  expect(isAcceptableJwksUrl("http://app.example/.well-known/jwks.json")).toBe(false);
  expect(isAcceptableJwksUrl("file:///etc/passwd")).toBe(false);
  expect(isAcceptableJwksUrl("not a url")).toBe(false);
});
