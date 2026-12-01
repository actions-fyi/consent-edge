import { expect, test } from "vitest";
import {
  appDraft,
  appInput,
  emptyAppDraft,
  isContactIdentity,
  periodsIssue,
} from "../src/admin/app-form.ts";
import { waitingRows, waitingTotal } from "../src/admin/waiting.ts";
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

test("a new site starts report-only, valid for a year, asked again 90 days before, with every regional rule", () => {
  expect(appInput({ ...emptyAppDraft(), jwksUrl: " https://shop.example/jwks.json " })).toEqual({
    jwksUrl: "https://shop.example/jwks.json",
    baseUrl: null,
    gateOrigin: null,
    validity: "P1Y",
    askAgainLead: "P90D",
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
    askAgainLead: "P30D",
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
    askAgainLead: "P30D",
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
  // An empty ask-again lead is left out: core chooses the one that fits the validity.
  expect(appInput({ ...draft, askAgainLead: " " })).not.toHaveProperty("askAgainLead");
});

test("the two periods of a site fit together when the lead is shorter than the validity", () => {
  const periods = (validity: string, askAgainLead: string) =>
    periodsIssue({ validity, askAgainLead });
  expect(periods("P1Y", "P90D")).toBeNull();
  expect(periods("P30D", "P7D")).toBeNull();
  // No lead: asked only after the expiry.
  expect(periods("P30D", "PT0S")).toBeNull();
  expect(periods("P30D", "")).toBeNull();
  expect(periods("", "P90D")).toBeNull();
  expect(periods("P30D", "P30D")).toBe("too_long");
  expect(periods("P6M", "P1Y")).toBe("too_long");
  expect(periods("P1Y", "90 days")).toBe("invalid");
  expect(periods("a year", "")).toBe("invalid");
});

test("a contact is an email address without case, or a subject", () => {
  expect(isContactIdentity("Privacy@Example.org", "privacy@example.org")).toBe(true);
  expect(isContactIdentity("privacy@example.org", "ops@example.org")).toBe(false);
  expect(isContactIdentity("sub:abc", "abc")).toBe(true);
  expect(isContactIdentity("sub:abc", "ABC")).toBe(false);
});

test("the records that wait: core first, then each site's middleware and app, and the oldest of all", () => {
  const status = {
    core: { waiting: 2, since: "2026-12-01T08:00:00.000Z" },
    reports: [
      {
        app: "shop",
        source: "app" as const,
        waiting: 0,
        since: null,
        reportedAt: "2026-12-01T10:00:00.000Z",
        receivedAt: "2026-12-01T10:00:01.000Z",
      },
      {
        app: "shop",
        source: "gate" as const,
        waiting: 3,
        since: "2026-12-01T06:30:00.000Z",
        reportedAt: "2026-12-01T10:00:00.000Z",
        receivedAt: "2026-12-01T10:00:01.000Z",
      },
    ],
  };
  expect(waitingRows(status).map((row) => [row.key, row.source, row.app, row.waiting])).toEqual([
    ["core", "core", null, 2],
    ["shop app", "app", "shop", 0],
    ["shop gate", "gate", "shop", 3],
  ]);
  expect(waitingTotal(status)).toEqual({ waiting: 5, since: "2026-12-01T06:30:00.000Z" });
  expect(waitingTotal({ core: { waiting: 0, since: null }, reports: [] })).toEqual({
    waiting: 0,
    since: null,
  });
});
