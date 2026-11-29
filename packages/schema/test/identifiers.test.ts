import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  AppSlugSchema,
  formatPurpose,
  formatSubject,
  isAppSlug,
  isPurpose,
  isSubject,
  OrganisationSubjectSchema,
  parsePurpose,
  parseSubject,
  PersonSubjectSchema,
  PurposeIdSchema,
  subjectApp,
  subjectKind,
  SubjectSchema,
} from "../src/index.ts";

describe("app slug (§2)", () => {
  test.each(["example", "a", "my-app", "app2", "0day", "a".repeat(64)])("accepts %s", (slug) => {
    expect(isAppSlug(slug)).toBe(true);
    expect(v.is(AppSlugSchema, slug)).toBe(true);
  });

  test.each([
    "",
    "Example",
    "my_app",
    "-app",
    "app-",
    "my app",
    "a/b",
    "a:b",
    "a".repeat(65),
    "cat",
    "é",
  ])("rejects %j", (slug) => {
    expect(isAppSlug(slug)).toBe(false);
    expect(v.is(AppSlugSchema, slug)).toBe(false);
  });

  test("rejects values that are not strings", () => {
    expect(isAppSlug(1)).toBe(false);
    expect(v.is(AppSlugSchema, null)).toBe(false);
  });
});

describe("subject (§2)", () => {
  test("parses the three kinds", () => {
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

  test("format is the inverse of parse", () => {
    for (const subject of ["device:sub_3kTm", "person:example/8841", "org:example/inst_5512"]) {
      const parsed = parseSubject(subject);
      expect(parsed).toBeDefined();
      if (parsed) expect(formatSubject(parsed)).toBe(subject);
    }
  });

  test("format rejects invalid parts", () => {
    expect(() => formatSubject({ kind: "person", app: "Example", id: "1" })).toThrow(TypeError);
    expect(() => formatSubject({ kind: "device", id: "" })).toThrow(TypeError);
    expect(() => formatSubject({ kind: "organisation", app: "example", id: "a/b" })).toThrow(
      TypeError,
    );
  });

  test.each([
    "",
    "device:",
    "device:a b",
    "device:example/1",
    "person:8841",
    "person:example/",
    "person:/8841",
    "person:Example/8841",
    "person:cat/8841",
    "person:example/a/b",
    "person:example/jane@example.com",
    "organisation:example/1",
    "org:example",
    "user:example/1",
    "example/8841",
    "person:example/8841\n",
    " person:example/8841",
    `device:${"a".repeat(129)}`,
  ])("rejects %j", (subject) => {
    expect(parseSubject(subject)).toBeUndefined();
    expect(isSubject(subject)).toBe(false);
    expect(v.is(SubjectSchema, subject)).toBe(false);
  });

  test("an ID may be 128 characters of the unreserved set", () => {
    expect(isSubject(`device:${"aZ0._~-x".repeat(16)}`)).toBe(true);
  });

  test("kind and app", () => {
    expect(subjectKind("device:x")).toBe("device");
    expect(subjectKind("person:example/1")).toBe("person");
    expect(subjectKind("org:example/1")).toBe("organisation");
    expect(subjectKind("nope")).toBeUndefined();
    expect(subjectApp("org:example/1")).toBe("example");
    expect(subjectApp("device:x")).toBeUndefined();
    expect(subjectApp("nope")).toBeUndefined();
  });

  test("kind-specific schemas", () => {
    expect(v.is(PersonSubjectSchema, "person:example/1")).toBe(true);
    expect(v.is(PersonSubjectSchema, "org:example/1")).toBe(false);
    expect(v.is(PersonSubjectSchema, "device:x")).toBe(false);
    expect(v.is(OrganisationSubjectSchema, "org:example/1")).toBe(true);
    expect(v.is(OrganisationSubjectSchema, "person:example/1")).toBe(false);
  });
});

describe("purpose (§2)", () => {
  test("parses app and catalogue purposes", () => {
    expect(parsePurpose("example/ai-summaries")).toEqual({
      catalogue: false,
      app: "example",
      name: "ai-summaries",
    });
    expect(parsePurpose("cat/google/analytics")).toEqual({
      catalogue: true,
      vendor: "google",
      name: "analytics",
    });
  });

  test("format is the inverse of parse", () => {
    for (const purpose of ["example/ai-summaries", "cat/google/analytics"]) {
      const parsed = parsePurpose(purpose);
      expect(parsed).toBeDefined();
      if (parsed) expect(formatPurpose(parsed)).toBe(purpose);
    }
    expect(() => formatPurpose({ catalogue: false, app: "cat", name: "x" })).toThrow(TypeError);
    expect(() => formatPurpose({ catalogue: true, vendor: "V", name: "x" })).toThrow(TypeError);
  });

  test.each([
    "",
    "example",
    "example/",
    "/name",
    "example/Name",
    "example/a_b",
    "example/a/b",
    "cat/analytics",
    "cat/google/analytics/extra",
    "cat//analytics",
    "example/name ",
    "example:name",
  ])("rejects %j", (purpose) => {
    expect(parsePurpose(purpose)).toBeUndefined();
    expect(isPurpose(purpose)).toBe(false);
    expect(v.is(PurposeIdSchema, purpose)).toBe(false);
  });

  test("schema accepts valid IDs", () => {
    expect(v.is(PurposeIdSchema, "example/newsletter")).toBe(true);
    expect(v.is(PurposeIdSchema, "cat/vendor/name")).toBe(true);
    expect(isPurpose(7)).toBe(false);
  });
});
