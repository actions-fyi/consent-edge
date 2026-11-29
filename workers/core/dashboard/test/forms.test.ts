import { expect, test } from "vitest";
import { appInput } from "../src/admin/app-form.ts";
import { sectionInput } from "../src/admin/section-form.ts";
import { listOf, setupInput } from "../src/admin/setup-form.ts";

test("lists are split on commas and spaces, without duplicates", () => {
  expect(listOf("en, de;fr  en")).toEqual(["en", "de", "fr"]);
  expect(listOf("  ")).toEqual([]);
});

test("the setup form sends the contact, lists and named variables", () => {
  expect(
    setupInput({
      privacyContact: "  privacy@example.org ",
      locales: "en, de",
      regions: "",
      controller: { name: " Acme ", address: "", email: "p@example.org" },
      extra: [
        { name: "dpo.name", value: "D. Po" },
        { name: "", value: "ignored" },
        { name: "empty.value", value: " " },
      ],
    }),
  ).toEqual({
    privacyContact: "privacy@example.org",
    locales: ["en", "de"],
    variables: {
      "controller.name": "Acme",
      "controller.email": "p@example.org",
      "dpo.name": "D. Po",
    },
  });
});

test("the app form sends no empty base URL or environment", () => {
  expect(
    appInput({
      id: "shop",
      jwksUrl: " https://shop.example/keys ",
      baseUrl: " ",
      ciTrust: [
        { repository: "acme/shop", ref: "refs/heads/main", environment: "" },
        { repository: "acme/shop", ref: "refs/tags/v1", environment: "production" },
      ],
    }),
  ).toEqual({
    jwksUrl: "https://shop.example/keys",
    baseUrl: null,
    ciTrust: [
      { repository: "acme/shop", ref: "refs/heads/main" },
      { repository: "acme/shop", ref: "refs/tags/v1", environment: "production" },
    ],
  });
});

test("the section form turns empty limits into none", () => {
  expect(
    sectionInput({
      document: "privacy_notice",
      text: "## Text",
      owner: "deployer",
      app: "",
      locale: " ",
      regions: "",
      position: "before",
      sort: Number.NaN,
    }),
  ).toEqual({
    document: "privacy_notice",
    text: "## Text",
    owner: "deployer",
    app: null,
    locale: null,
    regions: null,
    position: "before",
    sort: 0,
  });
  expect(
    sectionInput({
      document: "terms",
      text: "x",
      owner: "catalogue",
      app: "shop",
      locale: "de",
      regions: "EU, DE",
      position: "after",
      sort: 3,
    }),
  ).toMatchObject({ app: "shop", locale: "de", regions: ["EU", "DE"], sort: 3 });
});
