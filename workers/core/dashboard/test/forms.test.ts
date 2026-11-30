import { expect, test } from "vitest";
import { appDraft, appInput, emptyAppDraft, isContactIdentity } from "../src/admin/app-form.ts";
import {
  listOf,
  rightsOf,
  setupDraft,
  setupInput,
  variableRows,
  variablesOf,
} from "../src/admin/setup-form.ts";

test("lists are split on commas and spaces, without duplicates", () => {
  expect(listOf("en, de;fr  en")).toEqual(["en", "de", "fr"]);
  expect(listOf("  ")).toEqual([]);
});

test("variables become a record; rows without a name or a value are dropped", () => {
  expect(
    variablesOf([
      { name: " controller.name ", value: " Acme GmbH " },
      { name: "", value: "orphan" },
      { name: "dpo.name", value: "  " },
    ]),
  ).toEqual({ "controller.name": "Acme GmbH" });
  expect(variableRows({ b: "2", a: "1" })).toEqual([
    { name: "a", value: "1" },
    { name: "b", value: "2" },
  ]);
});

test("the setup form offers the controller's variables and keeps what is stored", () => {
  const draft = setupDraft({
    privacyContact: null,
    variables: { "controller.name": "Acme", "dpo.name": "Ada" },
    rightsSections: [{ jurisdiction: ["EU", "US-CA"], locale: null, markdown: "## Rights" }],
  });
  expect(draft.privacyContact).toBe("");
  expect(draft.variables).toEqual([
    { name: "controller.address", value: "" },
    { name: "controller.email", value: "" },
    { name: "controller.name", value: "Acme" },
    { name: "dpo.name", value: "Ada" },
  ]);
  expect(draft.rights).toEqual([{ jurisdiction: "EU, US-CA", locale: "", markdown: "## Rights" }]);
});

test("the setup form sends the contact, the filled variables and the rights sections", () => {
  expect(
    setupInput({
      privacyContact: " privacy@example.org ",
      variables: [
        { name: "controller.name", value: "Acme" },
        { name: "controller.email", value: "" },
      ],
      rights: [
        { jurisdiction: "eu, us-ca", locale: " de ", markdown: " ## Ihre Rechte " },
        { jurisdiction: "DE", locale: "", markdown: "   " },
      ],
    }),
  ).toEqual({
    privacyContact: "privacy@example.org",
    variables: { "controller.name": "Acme" },
    rightsSections: [{ jurisdiction: ["EU", "US-CA"], locale: "de", markdown: "## Ihre Rechte" }],
  });
  expect(rightsOf([{ jurisdiction: "", locale: "", markdown: "Text" }])).toEqual([
    { jurisdiction: [], locale: null, markdown: "Text" },
  ]);
});

test("a new site starts report-only, valid for a year, with every regional rule", () => {
  expect(appInput({ ...emptyAppDraft(), jwksUrl: " https://shop.example/jwks.json " })).toEqual({
    jwksUrl: "https://shop.example/jwks.json",
    baseUrl: null,
    gateOrigin: null,
    validity: "P1Y",
    cspMode: "report-only",
    regionRules: null,
    variables: {},
    privacyContact: null,
  });
});

test("the site form sends the whole record, because a PUT replaces it", () => {
  const draft = appDraft({
    id: "shop",
    jwksUrl: "https://shop.example/jwks.json",
    baseUrl: "https://shop.example/consentedge",
    gateOrigin: "https://www.shop.example",
    validity: "P6M",
    cspMode: "enforce",
    regionRules: ["us-ca", "eu"],
    variables: { "controller.name": "Shop Ltd" },
    privacyContact: "legal@shop.example",
    createdAt: "2026-11-29T12:00:00.000Z",
    updatedAt: "2026-11-29T12:00:00.000Z",
  });
  expect(draft.allRules).toBe(false);
  expect(appInput(draft)).toEqual({
    jwksUrl: "https://shop.example/jwks.json",
    baseUrl: "https://shop.example/consentedge",
    gateOrigin: "https://www.shop.example",
    validity: "P6M",
    cspMode: "enforce",
    regionRules: ["eu", "us-ca"],
    variables: { "controller.name": "Shop Ltd" },
    privacyContact: "legal@shop.example",
  });
  // Choosing "every rule" forgets the ticks; an empty validity is the default.
  expect(appInput({ ...draft, allRules: true, validity: " " })).toMatchObject({
    regionRules: null,
    validity: "P1Y",
  });
});

test("a contact is an email address without case, or a subject", () => {
  expect(isContactIdentity("Privacy@Example.org", "privacy@example.org")).toBe(true);
  expect(isContactIdentity("privacy@example.org", "ops@example.org")).toBe(false);
  expect(isContactIdentity("sub:abc", "abc")).toBe(true);
  expect(isContactIdentity("sub:abc", "ABC")).toBe(false);
});
