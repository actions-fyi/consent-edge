import { expect, test } from "vitest";
import {
  editBase,
  FINDING_ATTRIBUTE,
  findingName,
  siteKind,
  suggestedPattern,
} from "../src/admin/findings.ts";

const version = (number: number, state: string, source: string) =>
  ({ version: { number, state, source } }) as never;

test("each kind of finding belongs to one attribute of a declaration", () => {
  expect(FINDING_ATTRIBUTE).toEqual({
    cookie: "cookies",
    storage: "storage",
    script: "scripts",
    host: "hosts",
  });
});

test("the suggested pattern covers exactly what was seen", () => {
  expect(suggestedPattern({ kind: "cookie", name: "_ga" })).toBe("_ga");
  expect(suggestedPattern({ kind: "storage", name: "cart.items" })).toBe("cart.items");
  expect(suggestedPattern({ kind: "host", host: "api.tracker.example" })).toBe(
    "api.tracker.example",
  );
  expect(suggestedPattern({ kind: "script", host: "cdn.example", name: "/tag/a.js" })).toBe(
    "cdn.example/tag/a.js",
  );
  // A script of the site's own origin has no host: the path alone.
  expect(suggestedPattern({ kind: "script", name: "/js/stats.js" })).toBe("/js/stats.js");
  expect(suggestedPattern({ kind: "script", host: "cdn.example" })).toBe("cdn.example");
  expect(suggestedPattern({ kind: "cookie" })).toBe("");
});

test("a finding is called by its name, its host, or both", () => {
  expect(findingName({ kind: "cookie", name: "_ga" })).toBe("_ga");
  expect(findingName({ kind: "host", host: "x.example" })).toBe("x.example");
  expect(findingName({ kind: "script", host: "x.example", name: "/a.js" })).toBe("x.example/a.js");
});

test("who writes a site's policy follows from its newest version", () => {
  expect(siteKind([])).toBe("none");
  expect(siteKind([version(2, "pending", "served"), version(1, "in_force", "authored")])).toBe(
    "served",
  );
  expect(siteKind([version(1, "in_force", "authored")])).toBe("authored");
});

test("a change starts from the newest version that still counts", () => {
  expect(editBase([])).toBeNull();
  const versions = [
    version(4, "rejected", "authored"),
    version(3, "pending", "authored"),
    version(2, "in_force", "authored"),
    version(1, "superseded", "authored"),
  ] as { version: { number: number; state: string } }[];
  expect((editBase(versions as never) as { version: { number: number } }).version.number).toBe(3);
  expect(editBase([version(1, "rejected", "authored")])).toBeNull();
});
