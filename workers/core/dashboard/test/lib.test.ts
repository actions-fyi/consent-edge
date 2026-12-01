import type { Hash } from "@consentedge/schema";
import { expect, test } from "vitest";
import { daysUntil, deadlineTone } from "../src/shared/lib/deadline.ts";
import { durationParts, formatDuration } from "../src/shared/lib/duration.ts";
import { eventDetail } from "../src/shared/lib/event-view.ts";
import { fragmentParams, looksLikeJwt, takeFragmentToken } from "../src/shared/lib/fragment.ts";
import { matchPath, relativePath } from "../src/shared/lib/router.svelte.ts";
import { describeSubject, titleFromName } from "../src/shared/lib/subject.ts";
import { decisionTone, requestTone, reviewTone, stateTone, tierTone } from "../src/admin/tones.ts";

const DAY = 86_400_000;
const now = Date.parse("2026-11-29T12:00:00.000Z");
const at = (days: number): string => new Date(now + days * DAY).toISOString();

test("days until a deadline are rounded up, and negative after it", () => {
  expect(daysUntil(at(30), now)).toBe(30);
  expect(daysUntil(at(0.2), now)).toBe(1);
  expect(daysUntil(at(-0.5), now)).toBe(-0);
  expect(daysUntil(at(-3), now)).toBe(-3);
});

test("a request's tone: done, overdue, due soon or open", () => {
  expect(deadlineTone({ status: "in_progress", deadline: at(20) }, now)).toBe("open");
  expect(deadlineTone({ status: "pending", deadline: at(7) }, now)).toBe("soon");
  expect(deadlineTone({ status: "pending", deadline: at(-1) }, now)).toBe("overdue");
  expect(deadlineTone({ status: "failed", deadline: at(-0.01) }, now)).toBe("overdue");
  expect(deadlineTone({ status: "pending", deadline: at(20), overdue: true }, now)).toBe("overdue");
  // A completed request is never overdue, whenever it was completed.
  expect(deadlineTone({ status: "completed", deadline: at(-40) }, now)).toBe("done");
});

test("durations are read and written out in the user's language", () => {
  expect(durationParts("P1Y6M")).toEqual([
    { unit: "year", value: 1 },
    { unit: "month", value: 6 },
  ]);
  expect(durationParts("PT12H")).toEqual([{ unit: "hour", value: 12 }]);
  expect(durationParts("ninety days")).toBeNull();
  expect(formatDuration("en", "P90D")).toBe("90 days");
  expect(formatDuration("en", "P1Y")).toBe("1 year");
  expect(formatDuration("de", "P2Y")).toBe("2 Jahre");
  expect(formatDuration("en", "P1Y6M")).toMatch(/^1 year,? 6 months$/);
  expect(formatDuration("en", "forever")).toBe("forever");
});

test("the token is taken from the fragment, and the fragment removed", () => {
  const jwt = "aaa.bbb.ccc";
  const calls: string[] = [];
  const host = {
    location: { hash: `#token=${jwt}&lang=de`, pathname: "/user/", search: "?lang=de" },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
        calls.push(String(url));
      },
    },
  };
  expect(takeFragmentToken("token", host)).toBe(jwt);
  expect(calls).toEqual(["/user/?lang=de"]);
});

test("a fragment without a token, or with something that is no token, gives none", () => {
  const history = { state: null, replaceState: () => {} };
  const location = (hash: string) => ({ hash, pathname: "/user/", search: "" });
  expect(takeFragmentToken("token", { location: location(""), history })).toBeNull();
  expect(takeFragmentToken("token", { location: location("#other=1"), history })).toBeNull();
  expect(takeFragmentToken("token", { location: location("#token=<script>"), history })).toBeNull();
  expect(looksLikeJwt("a.b")).toBe(false);
  expect(fragmentParams("#a=1&b=2").get("b")).toBe("2");
});

test("paths are matched against patterns", () => {
  expect(matchPath("/policy/:id", "/policy/sha256%3Aabc")).toEqual({ id: "sha256:abc" });
  expect(matchPath("/apps/:app", "/apps")).toBeNull();
  expect(matchPath("/apps", "/apps/")).toEqual({});
  expect(matchPath("/apps/:app", "/apps/%E0%A4%A")).toBeNull();
  expect(matchPath("/documents/:document/:version", "/documents/terms/v1")).toEqual({
    document: "terms",
    version: "v1",
  });
});

test("a browser path becomes a path within the dashboard", () => {
  expect(relativePath("/admin", "/admin/")).toBe("/");
  expect(relativePath("/admin", "/admin")).toBe("/");
  expect(relativePath("/admin", "/admin/apps/")).toBe("/apps");
  expect(relativePath("/user", "/user/versions/3")).toBe("/versions/3");
});

test("subjects and names for display", () => {
  expect(describeSubject("person:shop/u-1")).toEqual({ kind: "person", id: "u-1" });
  expect(describeSubject("org:shop/acme")).toEqual({ kind: "organisation", id: "acme" });
  expect(describeSubject("device:abc123")).toEqual({ kind: "device", id: "abc123" });
  expect(describeSubject("nonsense")).toEqual({ kind: null, id: "nonsense" });
  expect(titleFromName("product-analytics")).toBe("Product analytics");
});

test("what an event is about", () => {
  const hash = (digit: string): Hash => `sha256:${digit.repeat(64)}` as Hash;
  const base = {
    v: 0,
    id: hash("0"),
    app: "shop",
    subject: "person:shop/ada",
    occurredAt: "2026-11-29T12:00:00.000Z",
    origin: "core",
  } as const;
  const person = { actor: "person:shop/ada", authority: ["consent.manage" as const] };
  expect(
    eventDetail({
      ...base,
      ...person,
      type: "consent",
      version: 3,
      policy: hash("1"),
      offered: {
        newsletter: { revision: 1, block: hash("2") },
        analytics: { revision: 2, block: hash("3") },
      },
      granted: ["newsletter"],
      presented: ["analytics", "newsletter"],
      proof: hash("4"),
    }),
  ).toBe("v3 · −analytics · +newsletter");
  expect(eventDetail({ ...base, ...person, type: "withdrawn", declarations: ["newsletter"] })).toBe(
    "−newsletter",
  );
  expect(
    eventDetail({
      ...base,
      ...person,
      type: "merged",
      from: "device:abc",
      carried: {
        newsletter: {
          revision: 1,
          version: 3,
          policy: hash("1"),
          block: hash("2"),
          consent: hash("5"),
          givenAt: "2026-11-28T12:00:00.000Z",
        },
      },
    }),
  ).toBe("device:abc · +newsletter");
  // A merge that carries the visitor's answer: the version answered, and what stays declined.
  expect(
    eventDetail({
      ...base,
      ...person,
      type: "merged",
      from: "device:abc",
      carried: {},
      answered: {
        version: 3,
        policy: hash("1"),
        at: "2026-11-28T12:00:00.000Z",
        presented: ["analytics", "newsletter"],
        declined: ["analytics"],
      },
    }),
  ).toBe("device:abc · v3 · −analytics");
  expect(
    eventDetail({
      ...base,
      actor: "person:shop/ada",
      authority: ["data.request"],
      type: "request_erasure",
      request: "req_12345678901",
      deadline: "2026-12-29T12:00:00.000Z",
      declaration: "newsletter",
    }),
  ).toBe("#req_1234 · newsletter");
  expect(eventDetail({ ...base, type: "request_completed", request: "req_1" })).toBe("#req_1");
});

test("badge tones", () => {
  expect([tierTone("breaking"), tierTone("additive"), tierTone("editorial")]).toEqual([
    "danger",
    "warn",
    "",
  ]);
  expect(["pending", "approved", "in_force", "rejected", "superseded"].map(stateTone)).toEqual([
    "warn",
    "info",
    "ok",
    "danger",
    "",
  ]);
  expect(requestTone("completed", false)).toBe("ok");
  expect(requestTone("in_progress", false)).toBe("info");
  expect(requestTone("in_progress", true)).toBe("danger");
  expect(requestTone("failed", false)).toBe("danger");
  expect(requestTone("pending", false)).toBe("warn");
  expect([decisionTone("unknown"), decisionTone("blocked")]).toEqual(["danger", "warn"]);
  expect([reviewTone("reviewed"), reviewTone("pending")]).toEqual(["ok", "warn"]);
});
