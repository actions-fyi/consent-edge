import { describe, expect, test } from "vitest";
import {
  CONSENTEDGE_SECTION,
  CONSENTEDGE_SECTION_VERSION,
  consentedgeDeclaration,
  consentedgeSectionLanguage,
  hashBlock,
  hashPolicy,
  OWN_COOKIE_PATTERNS,
  policyVariables,
  renderPolicy,
  RESERVED_DECLARATION_ID,
  templateVariables,
  validatePolicy,
  withConsentedgeSection,
  type RenderOptions,
} from "../src/index.ts";
import { DE, EXAMPLE_PRIVACY_MD, examplePolicy, JP, UNKNOWN, US_CA } from "./fixtures.ts";

const variables = { "contact.name": "Ada", "contact.email": "ada@example.org" };

function render(options: Partial<RenderOptions> = {}, source = EXAMPLE_PRIVACY_MD) {
  const result = renderPolicy(examplePolicy(source), { variables, jurisdiction: DE, ...options });
  if (!result.ok) throw new Error(`Missing: ${result.missing.join(", ")}`);
  return result;
}

describe("policyVariables (§4)", () => {
  test("lists the variables of free text and blocks, once, sorted", () => {
    expect(policyVariables(examplePolicy())).toEqual(["contact.email", "contact.name"]);
    const more = EXAMPLE_PRIVACY_MD.replace(
      "We measure",
      "{{#if jurisdiction JP}}{{jp.agent}}{{/if}} {{contact.name}} We measure",
    );
    expect(policyVariables(examplePolicy(more))).toEqual([
      "contact.email",
      "contact.name",
      "jp.agent",
    ]);
  });
});

describe("renderPolicy (§4)", () => {
  test("fills variables and drops the comments", () => {
    const { markdown } = render();
    expect(markdown).toBe(
      [
        "# Privacy policy",
        "",
        "Example Ltd runs this site. Questions go to Ada at ada@example.org.",
        "",
        "## Your account",
        "",
        "We keep your email address to sign you in.",
        "",
        "## Performance measurement",
        "",
        "We measure which pages are used.",
        "",
      ].join("\n"),
    );
    expect(markdown).not.toContain("consentedge");
    expect(markdown).not.toContain("{{");
  });

  test("missing variables are reported and nothing is rendered", () => {
    const policy = examplePolicy();
    expect(renderPolicy(policy, { variables: {}, jurisdiction: DE })).toEqual({
      ok: false,
      missing: ["contact.email", "contact.name"],
    });
    expect(renderPolicy(policy, { variables: { "contact.name": "" }, jurisdiction: DE })).toEqual({
      ok: false,
      missing: ["contact.email"],
    });
  });

  test("a variable of a branch that is not kept is not needed", () => {
    const source = EXAMPLE_PRIVACY_MD.replace(
      "California residents",
      "{{ca.agent}}: California residents",
    );
    expect(render({}, source).markdown).not.toContain("ca.agent");
    const california = renderPolicy(examplePolicy(source), { variables, jurisdiction: US_CA });
    expect(california).toEqual({ ok: false, missing: ["ca.agent"] });
  });

  test("conditional blocks are decided for the jurisdiction", () => {
    expect(render({ jurisdiction: US_CA }).markdown).toContain(
      "We measure which pages are used.\n\nCalifornia residents can also opt out of the sale of this data.\n",
    );
    expect(render({ jurisdiction: DE }).markdown).not.toContain("California");
  });

  test("a declaration is left out where its jurisdiction does not apply", () => {
    const japan = render({ jurisdiction: JP });
    expect(japan.markdown).not.toContain("Performance measurement");
    expect(japan.view.parts).toEqual([
      { kind: "text", markdown: expect.stringContaining("# Privacy policy") as string },
      { kind: "declaration", id: "account" },
    ]);
    expect(japan.view.categories.map((category) => category.id)).toEqual(["necessary"]);
    expect(render({ jurisdiction: UNKNOWN }).markdown).toContain("Performance measurement");
  });

  test("the view groups the applicable declarations by category, with labels", () => {
    const { view } = render({ party: { choices: { "performance-tracking": "granted" } } });
    expect(view.app).toBe("example");
    expect(view.jurisdiction).toEqual(DE);
    expect(view.categories).toEqual([
      {
        id: "necessary",
        base: "necessary",
        label: "Necessary",
        declarations: [
          {
            id: "account",
            revision: 1,
            optional: false,
            owner: "person",
            category: "necessary",
            dependsOn: [],
            zones: [],
            markdown: "## Your account\n\nWe keep your email address to sign you in.",
          },
        ],
      },
      {
        id: "performance",
        base: "measurement",
        label: "Performance",
        declarations: [
          {
            id: "performance-tracking",
            revision: 2,
            optional: true,
            owner: "person",
            category: "performance",
            dependsOn: ["account"],
            zones: [],
            markdown: "## Performance measurement\n\nWe measure which pages are used.",
            choice: "granted",
          },
        ],
      },
    ]);
  });

  test("categories come in base order, added ones after their base", () => {
    const source = EXAMPLE_PRIVACY_MD.replace(
      "<!-- consentedge:declaration\nid: account",
      "<!-- consentedge:declaration\nid: ads\noptional: true\nowner: person\ncategory: marketing\n-->\nAds.\n<!-- /consentedge:declaration -->\n\n<!-- consentedge:declaration\nid: account",
    );
    const { view } = render({}, source);
    expect(view.categories.map((category) => category.id)).toEqual([
      "necessary",
      "performance",
      "marketing",
    ]);
    expect(view.parts.filter((part) => part.kind === "declaration")).toEqual([
      { kind: "declaration", id: "ads" },
      { kind: "declaration", id: "account" },
      { kind: "declaration", id: "performance-tracking" },
    ]);
  });

  test("with a party, each optional block states the current choice", () => {
    expect(render({ party: { choices: {} } }).markdown).toContain(
      "We measure which pages are used.\n\n**Your choice:** not chosen yet\n",
    );
    expect(
      render({ party: { choices: { "performance-tracking": { state: "withdrawn" } } } }).markdown,
    ).toContain("**Your choice:** withdrawn");
    const german = render(
      { party: { choices: { "performance-tracking": "granted" } } },
      EXAMPLE_PRIVACY_MD.replace("locale: en", "locale: de-AT"),
    );
    expect(german.markdown).toContain("**Ihre Auswahl:** erlaubt");
    expect(german.view.categories[0]?.label).toBe("Erforderlich");
    expect(render().markdown).not.toContain("Your choice");
  });

  test("a declaration the signal refuses says so", () => {
    const result = render({
      jurisdiction: US_CA,
      party: { choices: {}, refused: ["performance-tracking"] },
    });
    expect(result.markdown).toContain("**Your choice:** refused by your browser's Global Privacy");
    expect(result.view.categories[1]?.declarations[0]).toMatchObject({
      choice: "none",
      gpcRefused: true,
    });
  });

  test("the rights section follows the policy's parts, before consentedge's own section", () => {
    const rights = (jurisdiction: typeof DE, locale: string): string | null =>
      jurisdiction.rule === "europe" ? `## Your rights (${locale})\n\nAsk {{contact.name}}.` : null;
    const policy = withConsentedgeSection(examplePolicy());
    const europe = renderPolicy(policy, { variables, jurisdiction: DE, rights });
    if (!europe.ok) throw new Error("Not rendered");
    expect(europe.view.parts.map((part) => part.kind)).toEqual([
      "text",
      "declaration",
      "declaration",
      "rights",
      "declaration",
    ]);
    expect(europe.markdown).toContain("## Your rights (en)\n\nAsk Ada.\n\n## How your privacy");
    const japan = renderPolicy(policy, { variables, jurisdiction: JP, rights });
    expect(japan.ok && japan.view.parts.some((part) => part.kind === "rights")).toBe(false);
    const plain = render({ rights });
    expect(plain.view.parts.at(-1)?.kind).toBe("rights");
    expect(renderPolicy(policy, { variables: {}, jurisdiction: DE, rights })).toMatchObject({
      ok: false,
    });
  });
});

describe("consentedge's own section (§4)", () => {
  test("is a versioned constant text in English and German, without variables", () => {
    expect(CONSENTEDGE_SECTION_VERSION).toBe(3);
    expect(Object.keys(CONSENTEDGE_SECTION)).toEqual(["en", "de"]);
    for (const text of Object.values(CONSENTEDGE_SECTION)) {
      expect(templateVariables(text)).toEqual([]);
      expect(text).not.toContain("{{");
    }
  });

  test("covers opaque IDs, consent records, the proof of consent and identity merge", () => {
    const { en, de } = CONSENTEDGE_SECTION;
    for (const phrase of [
      "Opaque IDs",
      "Consent records",
      "Proof of consent",
      "Signing in",
      "scrolling",
      "key presses",
      "reached the end of the policy",
      "which button you pressed",
      "IP address",
      "erased with it",
      "never treated as a refusal",
    ]) {
      expect(en).toContain(phrase);
    }
    for (const phrase of [
      "Pseudonyme Kennungen",
      "Nachweis der Einwilligung",
      "IP-Adresse",
      "Anmeldung",
    ]) {
      expect(de).toContain(phrase);
    }
  });

  test("the text has fixed hashes: a change must raise the version", async () => {
    expect(await hashBlock(CONSENTEDGE_SECTION.en)).toBe(
      "sha256:fb0bdb27ff4f68dcfb1c0590c0afdfe995093f1a547de1decfc37a2128b1876b",
    );
    expect(await hashBlock(CONSENTEDGE_SECTION.de)).toBe(
      "sha256:0f13beb1c151ae91d1d0eb5772147662a92b9d3ee71482c9280dafd160ab5bf3",
    );
  });

  test("the language follows the locale", () => {
    expect(consentedgeSectionLanguage("de")).toBe("de");
    expect(consentedgeSectionLanguage("de-CH")).toBe("de");
    expect(consentedgeSectionLanguage("en-GB")).toBe("en");
    expect(consentedgeSectionLanguage("fr")).toBe("en");
    expect(consentedgeSectionLanguage("den")).toBe("en");
  });

  test("is appended as a required declaration with the reserved ID", async () => {
    const policy = examplePolicy();
    const served = withConsentedgeSection(policy);
    expect(served.body.at(-1)).toEqual({ declaration: RESERVED_DECLARATION_ID });
    const own = served.declarations.at(-1);
    expect(own).toEqual(consentedgeDeclaration("en"));
    expect(own).toMatchObject({
      id: "consentedge",
      revision: CONSENTEDGE_SECTION_VERSION,
      optional: false,
      owner: "person",
      category: "necessary",
      jurisdiction: [],
      cookies: [...OWN_COOKIE_PATTERNS],
    });
    expect(Object.keys(own?.data ?? {})).toEqual([
      "consent.identity_link",
      "consent.interaction_trace",
      "consent.party_id",
      "consent.records",
    ]);
    expect(validatePolicy(served).ok).toBe(false);
    expect(validatePolicy(served, { allowReserved: true }).ok).toBe(true);
    expect(await hashPolicy(policy)).not.toBe(await hashPolicy(served));
    expect(() => withConsentedgeSection(served)).toThrow(TypeError);
  });

  test("is rendered for every jurisdiction", () => {
    for (const jurisdiction of [DE, US_CA, JP, UNKNOWN]) {
      const result = renderPolicy(withConsentedgeSection(examplePolicy()), {
        variables,
        jurisdiction,
      });
      expect(result.ok && result.markdown).toContain("## How your privacy choices are recorded");
      expect(result.ok && result.view.categories[0]?.declarations.at(-1)?.id).toBe("consentedge");
    }
  });
});
