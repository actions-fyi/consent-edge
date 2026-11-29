import { expect, test } from "vitest";
import { documentsOfPurpose, matchesVariant, outlineDocuments } from "../src/policy/documents.ts";
import { revisionOnPublication, sameBatch } from "../src/policy/lifecycle.ts";
import { resolveTemplate, templateVariables } from "../src/policy/template.ts";
import type { PlacementRecord, PolicyVersionRow } from "../src/store/index.ts";
import { currentVersions } from "../src/user/versions.ts";
import { h, manifestOf, purpose } from "./support/fixtures.ts";

test("template variables are replaced; unknown or malformed ones are reported and left in place", () => {
  const variables = {
    "controller.name": "Example GmbH",
    "controller.email": "privacy@example.org",
  };
  expect(resolveTemplate("No variables here.", variables)).toEqual({
    text: "No variables here.",
    missing: [],
  });
  expect(
    resolveTemplate("{{controller.name}} ({{ controller.email }}), {{controller.name}}", variables),
  ).toEqual({
    text: "Example GmbH (privacy@example.org), Example GmbH",
    missing: [],
  });
  expect(resolveTemplate("{{b.c}} {{ a }} {{Bad Name}} {{}}", variables)).toEqual({
    text: "{{b.c}} {{ a }} {{Bad Name}} {{}}",
    missing: ["", "Bad Name", "a", "b.c"],
  });
  // A value is inserted as it is: a value that looks like a placeholder is not resolved again.
  expect(resolveTemplate("{{a}}", { a: "{{b}}", b: "x" }).text).toBe("{{b}}");
  // Names on the object's prototype are not variables.
  expect(resolveTemplate("{{constructor}} {{toString}}", {}).missing).toEqual([
    "constructor",
    "toString",
  ]);
  expect(templateVariables("{{a}} and {{ b.c }} and {{a}}")).toEqual(["a", "b.c"]);
});

test("a purpose's section belongs to its instrument's document, and personal data to the privacy notice", () => {
  const of = (
    instrument: Parameters<typeof purpose>[2],
    cls: "personal" | "confidential" | "public",
  ) => documentsOfPurpose({ instrument, class: cls });
  expect(of("consent", "personal")).toEqual(["privacy_notice"]);
  expect(of("legitimate_interest", "public")).toEqual(["privacy_notice"]);
  expect(of("contract", "personal")).toEqual(["terms", "privacy_notice"]);
  expect(of("contract", "confidential")).toEqual(["terms"]);
  expect(of("processor_agreement", "personal")).toEqual(["processing_agreement", "privacy_notice"]);
  expect(of("confidentiality_terms", "confidential")).toEqual(["data_use"]);
});

test("limits on locale and regions match as declared; absent limits match everything", () => {
  expect(matchesVariant({}, "de", "EU")).toBe(true);
  expect(matchesVariant({ locale: null, regions: null }, "de", "EU")).toBe(true);
  expect(matchesVariant({ locale: "de" }, "de", "EU")).toBe(true);
  expect(matchesVariant({ locale: "de" }, "en", "EU")).toBe(false);
  expect(matchesVariant({ regions: ["EU", "CH"] }, "en", "CH")).toBe(true);
  expect(matchesVariant({ regions: ["EU"] }, "en", "US-CA")).toBe(false);
});

function placement(change: Partial<PlacementRecord>): PlacementRecord {
  return {
    id: "p",
    owner: "deployer",
    app: null,
    document: "privacy_notice",
    locale: null,
    regions: null,
    position: "after",
    sort: 0,
    hash: h("d"),
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...change,
  };
}

test("an outline orders placed and declared sections and names each hash once", () => {
  const shared = { path: "sections/shared.md", hash: h("1") };
  const manifest = manifestOf("example", [
    { ...purpose("example", "newsletter", "consent"), section: shared },
    { ...purpose("example", "analytics", "legitimate_interest"), section: shared },
    { ...purpose("example", "account", "contract"), section: { path: "a.md", hash: h("2") } },
    (({ section: _section, ...rest }) => rest)(purpose("example", "silent", "legal_obligation")),
  ]);
  const outlines = outlineDocuments(
    manifest,
    [
      placement({ id: "z", hash: h("a"), sort: 2 }),
      placement({ id: "y", hash: h("b"), sort: 1 }),
      placement({ id: "x", hash: h("c"), sort: 1, position: "before" }),
      // The same text as a declared section: it stays where it first appears.
      placement({ id: "w", hash: h("1"), sort: 9 }),
      placement({ id: "v", hash: h("e"), app: "another" }),
      placement({ id: "u", hash: h("f"), document: "imprint" }),
    ],
    ["en"],
    ["EU"],
  );
  expect(outlines.map((o) => [o.document, o.sections.map((s) => s.hash[7])])).toEqual([
    ["imprint", ["f"]],
    ["privacy_notice", ["c", "1", "2", "b", "a"]],
    ["terms", ["2"]],
  ]);
  const shared1 = outlines[1]?.sections[1];
  expect(shared1).toMatchObject({
    owner: "app",
    purposes: ["example/newsletter", "example/analytics"],
  });
  expect(outlineDocuments(manifestOf("example", []), [], ["en"], ["EU"])).toEqual([]);
});

function version(change: {
  id: string;
  tier?: PolicyVersionRow["tier"];
  revision?: number;
  manifest?: string;
  createdAt?: string;
  locale?: string;
  region?: string;
  effectiveAt?: string;
  document?: string;
}): PolicyVersionRow {
  return {
    id: h(change.id),
    app: "example",
    version: {
      v: 0,
      document: change.document ?? "terms",
      locale: change.locale ?? "en",
      region: change.region ?? "EU",
      sections: [h("a")],
      manifest: h(change.manifest ?? "7"),
      effectiveAt: change.effectiveAt ?? "2026-12-01T00:00:00.000Z",
    },
    state: "published",
    tier: change.tier ?? "additive",
    revision: change.revision ?? 1,
    createdAt: change.createdAt ?? "2026-11-01T00:00:00.000Z",
    approvedAt: null,
    approvedBy: null,
    publishedAt: null,
    rejectedAt: null,
  };
}

test("a document starts at revision 1; only a breaking version raises it; one change, one revision", () => {
  expect(revisionOnPublication(version({ id: "1", tier: "additive" }), [])).toBe(1);
  // The first version of a document is revision 1 even if the change was declared breaking.
  expect(revisionOnPublication(version({ id: "1", tier: "breaking" }), [])).toBe(1);
  const published = [version({ id: "1", revision: 1 }), version({ id: "2", revision: 3 })];
  const next = { manifest: "8", createdAt: "2026-11-02T00:00:00.000Z" };
  expect(revisionOnPublication(version({ id: "3", tier: "editorial", ...next }), published)).toBe(
    3,
  );
  expect(revisionOnPublication(version({ id: "3", tier: "additive", ...next }), published)).toBe(3);
  expect(revisionOnPublication(version({ id: "3", tier: "breaking", ...next }), published)).toBe(4);
  // Its sibling in another locale was published earlier, then something else came in between.
  const sibling = version({ id: "4", tier: "breaking", revision: 4, locale: "de", ...next });
  const between = version({ id: "5", revision: 4, manifest: "9" });
  expect(
    revisionOnPublication(version({ id: "3", tier: "breaking", ...next }), [
      ...published,
      sibling,
      between,
    ]),
  ).toBe(4);
  expect(sameBatch(sibling, version({ id: "3", ...next }))).toBe(true);
  expect(sameBatch(sibling, between)).toBe(false);
});

test("a user is shown the newest version of the variant that fits best", () => {
  const settings = { locales: ["en", "de"], regions: ["EU", "CH"] };
  const rows = [
    version({ id: "1", locale: "en", region: "EU", effectiveAt: "2026-01-01T00:00:00.000Z" }),
    version({ id: "2", locale: "en", region: "EU", effectiveAt: "2026-06-01T00:00:00.000Z" }),
    version({ id: "3", locale: "de", region: "EU", effectiveAt: "2026-02-01T00:00:00.000Z" }),
    version({ id: "4", locale: "de", region: "CH", effectiveAt: "2026-03-01T00:00:00.000Z" }),
    version({ id: "5", locale: "fr", region: "CH", document: "imprint" }),
  ];
  const pick = (locale?: string, region?: string) =>
    currentVersions(rows, { locale, region }, settings).get("terms")?.id[7];
  expect(pick("en", "EU")).toBe("2");
  expect(pick("de", "CH")).toBe("4");
  // The locale counts for more than the region: German in the default region.
  expect(pick("de", "US-CA")).toBe("3");
  // An unknown locale falls back to the deployment's first, in the requested region if there is one.
  expect(pick("it", "EU")).toBe("2");
  expect(pick()).toBe("2");
  // A document that exists in one variant only is shown in that one.
  expect(currentVersions(rows, { locale: "en" }, settings).get("imprint")?.id[7]).toBe("5");
  expect(currentVersions([{ ...rows[0]!, state: "pending" }], {}, settings).size).toBe(0);
});
