import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  AppSlugSchema,
  DeclarationIdListSchema,
  DeclarationIdSchema,
  DeviceSubjectSchema,
  durationSeconds,
  DurationSchema,
  formatSubject,
  isAppSlug,
  isDeclarationId,
  isSubject,
  LocaleSchema,
  OrganisationSubjectSchema,
  parseSubject,
  PersonSubjectSchema,
  RegionSchema,
  RESERVED_DECLARATION_ID,
  subjectApp,
  subjectKind,
  SubjectSchema,
} from "../src/index.ts";

describe("app slug (§2)", () => {
  test.each(["example", "a", "a-b", "a1", "0", "x".repeat(64)])("accepts %s", (slug) => {
    expect(isAppSlug(slug)).toBe(true);
    expect(v.is(AppSlugSchema, slug)).toBe(true);
  });

  test.each(["", "-a", "a-", "A", "a_b", "a.b", "a/b", "x".repeat(65), " a"])(
    "rejects %j",
    (slug) => {
      expect(isAppSlug(slug)).toBe(false);
    },
  );

  test("rejects values that are not strings", () => {
    expect(isAppSlug(1)).toBe(false);
    expect(isAppSlug(null)).toBe(false);
  });
});

describe("subject (§2)", () => {
  test("parses the three forms", () => {
    expect(parseSubject("device:sub_3kTm")).toEqual({ kind: "device", id: "sub_3kTm" });
    expect(parseSubject("person:example/8841")).toEqual({
      kind: "person",
      app: "example",
      id: "8841",
    });
    expect(parseSubject("org:example/inst_5512")).toEqual({
      kind: "organisation",
      app: "example",
      id: "inst_5512",
    });
  });

  test.each([
    "",
    "device:",
    "device:a b",
    "device:a/b",
    "person:8841",
    "person:Example/1",
    "person:example/",
    "organisation:example/1",
    "user:example/1",
    "person:example/a/b",
    `device:${"x".repeat(129)}`,
    "person:example/8841\n",
  ])("rejects %j", (subject) => {
    expect(parseSubject(subject)).toBeUndefined();
    expect(isSubject(subject)).toBe(false);
    expect(v.is(SubjectSchema, subject)).toBe(false);
  });

  test("format is the inverse of parse", () => {
    for (const subject of ["device:sub_3kTm", "person:example/8841", "org:example/inst_5512"]) {
      const parsed = parseSubject(subject);
      expect(parsed).toBeDefined();
      if (parsed) expect(formatSubject(parsed)).toBe(subject);
    }
    expect(() => formatSubject({ kind: "person", app: "Example", id: "1" })).toThrow(TypeError);
  });

  test("kind and app", () => {
    expect(subjectKind("device:a")).toBe("device");
    expect(subjectKind("org:example/1")).toBe("organisation");
    expect(subjectKind("nobody")).toBeUndefined();
    expect(subjectApp("person:example/1")).toBe("example");
    expect(subjectApp("device:a")).toBeUndefined();
  });

  test("the schemas by kind", () => {
    expect(v.is(PersonSubjectSchema, "person:example/1")).toBe(true);
    expect(v.is(PersonSubjectSchema, "org:example/1")).toBe(false);
    expect(v.is(DeviceSubjectSchema, "device:a")).toBe(true);
    expect(v.is(DeviceSubjectSchema, "person:example/1")).toBe(false);
    expect(v.is(OrganisationSubjectSchema, "org:example/1")).toBe(true);
    expect(v.is(OrganisationSubjectSchema, "device:a")).toBe(false);
  });
});

describe("declaration ID (§2)", () => {
  test("is a slug, local to one app's policy", () => {
    expect(isDeclarationId("performance-tracking")).toBe(true);
    expect(v.is(DeclarationIdSchema, "a")).toBe(true);
    for (const bad of ["", "Performance", "a_b", "example/a", "-a", "x".repeat(65)]) {
      expect(isDeclarationId(bad)).toBe(false);
    }
  });

  test("consentedge keeps one ID for its own section", () => {
    expect(RESERVED_DECLARATION_ID).toBe("consentedge");
    expect(isDeclarationId(RESERVED_DECLARATION_ID)).toBe(true);
  });

  test("lists in records are sorted and distinct", () => {
    expect(v.is(DeclarationIdListSchema, [])).toBe(true);
    expect(v.is(DeclarationIdListSchema, ["a", "b"])).toBe(true);
    expect(v.is(DeclarationIdListSchema, ["b", "a"])).toBe(false);
    expect(v.is(DeclarationIdListSchema, ["a", "a"])).toBe(false);
  });
});

describe("locale, region and duration", () => {
  test("locale", () => {
    for (const good of ["de", "en-GB", "zh-Hant-TW"]) expect(v.is(LocaleSchema, good)).toBe(true);
    for (const bad of ["", "DE", "d", "en_GB"]) expect(v.is(LocaleSchema, bad)).toBe(false);
  });

  test("region", () => {
    for (const good of ["EU", "DE", "US-CA", "CA-QC"]) expect(v.is(RegionSchema, good)).toBe(true);
    for (const bad of ["", "de", "USA", "US-", "US-CALI"]) {
      expect(v.is(RegionSchema, bad)).toBe(false);
    }
  });

  test("durations compare by length", () => {
    expect(v.is(DurationSchema, "P90D")).toBe(true);
    expect(v.is(DurationSchema, "90 days")).toBe(false);
    expect(durationSeconds("P1Y")).toBe(365 * 86400);
    expect(durationSeconds("P1M")).toBe(30 * 86400);
    expect(durationSeconds("PT12H")).toBe(12 * 3600);
    expect(() => durationSeconds("soon")).toThrow(TypeError);
  });
});
