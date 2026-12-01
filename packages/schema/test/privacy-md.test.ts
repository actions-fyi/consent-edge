import { describe, expect, test } from "vitest";
import {
  declarationDefinition,
  formatPrivacyMd,
  hashBlock,
  hashDefinition,
  hashPolicy,
  normalizeBlockText,
  parsePrivacyMd,
  policyHashes,
  snapshotDeclarations,
  snapshotHashes,
  transitiveDependencies,
  validatePolicy,
  type DeclarationIdOf,
  type PrivacyMdIssue,
} from "../src/index.ts";
import { EXAMPLE_PRIVACY_MD, examplePolicy, policyOf } from "./fixtures.ts";

function issues(source: string): PrivacyMdIssue[] {
  const result = parsePrivacyMd(source);
  if (result.ok) throw new Error("Expected errors");
  return result.issues;
}

function codes(source: string): string[] {
  return issues(source).map((issue) => `${issue.line}:${issue.code}`);
}

const A = "id: a\noptional: false\nowner: person";
const B = "id: b\noptional: true\nowner: person\ncategory: marketing";

describe("parsePrivacyMd (§3)", () => {
  test("parses the example into the canonical model", () => {
    const result = parsePrivacyMd(EXAMPLE_PRIVACY_MD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines).toEqual({ account: 11, "performance-tracking": 27 });
    expect(result.policy).toEqual({
      v: 0,
      app: "example",
      locale: "en",
      categories: [{ id: "performance", base: "measurement", label: "Performance" }],
      body: [
        {
          text: "# Privacy policy\n\nExample Ltd runs this site. Questions go to {{contact.name}} at {{contact.email}}.",
        },
        { declaration: "account" },
        { declaration: "performance-tracking" },
      ],
      declarations: [
        {
          id: "account",
          revision: 1,
          optional: false,
          owner: "person",
          category: "necessary",
          jurisdiction: [],
          dependsOn: [],
          data: { "account.email": ["collect", "store", "use"] },
          recipients: [],
          hosts: [],
          scripts: [],
          retention: "P2Y",
          cookies: ["session"],
          storage: [],
          zones: [],
          deletion: [],
          text: "## Your account\n\nWe keep your email address to sign you in.",
        },
        {
          id: "performance-tracking",
          revision: 2,
          optional: true,
          owner: "person",
          category: "performance",
          jurisdiction: ["EU", "US-CA"],
          dependsOn: ["account"],
          data: { "usage.page_views": ["collect", "use"] },
          recipients: ["example-analytics"],
          hosts: ["*.analytics.example"],
          scripts: ["cdn.analytics.example/tag/*.js"],
          retention: "P90D",
          cookies: ["_perf_*"],
          storage: ["perf.*"],
          zones: [],
          deletion: [
            {
              kind: "host",
              pattern: "*.analytics.example",
              how: "user",
              text: "Sign in at Example Analytics and delete your visitor profile.",
              link: "https://privacy.analytics.example/delete",
            },
          ],
          text: "## Performance measurement\n\nWe measure which pages are used.\n\n{{#if jurisdiction US-CA}}\nCalifornia residents can also opt out of the sale of this data.\n{{/if}}",
        },
      ],
    });
  });

  test("the file is plain Markdown: everything consentedge reads is in HTML comments", () => {
    const visible = EXAMPLE_PRIVACY_MD.replace(/<!--[\s\S]*?-->/g, "");
    expect(visible).not.toContain("consentedge");
    expect(visible).toContain("## Performance measurement");
  });

  test("line endings, a byte order mark and trailing spaces do not matter", () => {
    const windows = `﻿${EXAMPLE_PRIVACY_MD.replaceAll("\n", "\r\n")}`;
    const spaced = EXAMPLE_PRIVACY_MD.replaceAll("-->\n", "-->  \n");
    for (const source of [windows, spaced, EXAMPLE_PRIVACY_MD.replaceAll("\n", "\r")]) {
      expect(examplePolicy(source)).toEqual(examplePolicy());
    }
  });

  test("lists are canonical: repeated lines add up, and order does not matter", () => {
    const one = policyOf([`${A}\ncookies: b, a\ncookies: c\ndata: x = use, collect`]);
    const two = policyOf([`${A}\ndata: x = collect, use\ncookies: c,a ,  b`]);
    expect(examplePolicy(one)).toEqual(examplePolicy(two));
    expect(examplePolicy(one).declarations[0]?.cookies).toEqual(["a", "b", "c"]);
  });

  test("defaults: revision 1, and a required declaration is necessary", () => {
    const [declaration] = examplePolicy(policyOf([A])).declarations;
    expect(declaration?.revision).toBe(1);
    expect(declaration?.category).toBe("necessary");
  });

  test("comments in a consentedge comment, and other HTML comments, are left alone", () => {
    const source = policyOf([`# the account\n\n${A}`]).replace(
      "# Policy",
      "# Policy\n\n<!-- a note -->",
    );
    const policy = examplePolicy(source);
    expect(policy.body[0]).toEqual({ text: "# Policy\n\n<!-- a note -->" });
  });

  test.each<[string, string, string[]]>([
    ["no header", "# Policy\n", ["1:missing_header"]],
    ["text before the header", `Hello\n${policyOf([A])}`, ["2:header_not_first"]],
    [
      "two headers",
      `${policyOf([A])}<!-- consentedge:policy\napp: x\nlocale: en\n-->\n`,
      ["15:duplicate_header"],
    ],
    [
      "a header that is not closed",
      "<!-- consentedge:policy\napp: example\nlocale: en\n",
      ["1:unterminated_comment"],
    ],
    [
      "a declaration that is not closed",
      "<!-- consentedge:policy\napp: example\nlocale: en\n-->\n<!-- consentedge:declaration\nid: a\noptional: false\nowner: person\n-->\ntext\n",
      ["5:unterminated_declaration"],
    ],
    [
      "an end marker without a declaration",
      `${policyOf([A])}<!-- /consentedge:declaration -->\n`,
      ["15:unexpected_end_marker"],
    ],
    ["an unknown marker", `${policyOf([A])}<!-- consentedge:purpose -->\n`, ["15:unknown_marker"]],
    ["a line that is no attribute", policyOf([`${A}\nnot an attribute`]), ["12:invalid_line"]],
    ["an unknown attribute", policyOf([`${A}\ncolour: red`]), ["12:unknown_attribute"]],
    ["an attribute twice", policyOf([`${A}\nowner: person`]), ["12:duplicate_attribute"]],
    ["a list entry twice", policyOf([`${A}\ncookies: a, a`]), ["12:duplicate_attribute"]],
    ["a missing attribute", policyOf(["id: a\noptional: false"]), ["8:missing_attribute"]],
    [
      "an optional declaration without category",
      policyOf(["id: a\noptional: true\nowner: person"]),
      ["8:missing_attribute"],
    ],
    ["a bad ID", policyOf(["id: Not An ID\noptional: false\nowner: person"]), ["9:invalid_value"]],
    ["a bad revision", policyOf([`${A}\nrevision: 0`]), ["12:invalid_value"]],
    ["a bad owner", policyOf(["id: a\noptional: false\nowner: company"]), ["11:invalid_value"]],
    ["a bad optional", policyOf(["id: a\noptional: yes\nowner: person"]), ["10:invalid_value"]],
    ["a bad retention", policyOf([`${A}\nretention: 90 days`]), ["12:invalid_value"]],
    ["a bad cookie pattern", policyOf([`${A}\ncookies: *`]), ["12:invalid_value"]],
    ["a bad storage pattern", policyOf([`${A}\nstorage: a**b`]), ["12:invalid_value"]],
    ["a bad host pattern", policyOf([`${A}\nhosts: https://x.test`]), ["12:invalid_value"]],
    ["a host wildcard in the middle", policyOf([`${A}\nhosts: a.*.test`]), ["12:invalid_value"]],
    ["a bad script pattern", policyOf([`${A}\nscripts: x.test/a.js?v=1`]), ["12:invalid_value"]],
    ["a bad jurisdiction", policyOf([`${A}\njurisdiction: Europe`]), ["12:invalid_value"]],
    ["UK instead of GB", policyOf([`${A}\njurisdiction: UK`]), ["12:invalid_value"]],
    ["a bad data line", policyOf([`${A}\ndata: email`]), ["12:invalid_value"]],
    ["an unknown operation", policyOf([`${A}\ndata: email = sell`]), ["12:invalid_value"]],
    [
      "a data item twice",
      policyOf([`${A}\ndata: e = use\ndata: e = store`]),
      ["13:duplicate_attribute"],
    ],
    ["an empty list entry", policyOf([`${A}\ncookies: a,,b`]), ["12:invalid_value"]],
    [
      "a bad category line in the header",
      policyOf([A], "app: example\nlocale: en\ncategory: perf = speed"),
      ["4:invalid_value"],
    ],
    [
      "a category added twice",
      policyOf([A], "app: example\nlocale: en\ncategory: p = marketing\ncategory: p = measurement"),
      ["5:duplicate_attribute"],
    ],
    ["a bad app", policyOf([A], "app: Example\nlocale: en"), ["2:invalid_value"]],
    ["a missing locale", policyOf([A], "app: example"), ["1:missing_attribute"]],
  ])("reports %s with its line", (_name, source, expected) => {
    expect(codes(source)).toEqual(expected);
  });

  test("a declaration marker inside a block is an error", () => {
    const source = policyOf([A]).replace("Text.", "Text\n<!-- consentedge:declaration\nmore");
    expect(codes(source)).toContain("14:nested_marker");
  });

  test("a file that is too long is refused before it is read", () => {
    expect(codes(`${"x".repeat(1_000_001)}`)).toEqual(["1:too_long"]);
  });

  test("every error is reported, in line order, and none repeats a value", () => {
    const found = issues(
      policyOf([`${A}\ncolour: red\nretention: forever`, "id: b\noptional: maybe"]),
    );
    expect(found.map((issue) => issue.line)).toEqual([12, 13, 18, 20]);
    expect(JSON.stringify(found)).not.toContain("forever");
  });
});

describe("the rules of a policy (§3)", () => {
  test.each<[string, string, string[]]>([
    ["a duplicate ID", policyOf([A, A]), ["16:duplicate_declaration"]],
    [
      "the reserved ID",
      policyOf(["id: consentedge\noptional: false\nowner: person"]),
      ["8:reserved_declaration"],
    ],
    ["an unknown dependency", policyOf([`${A}\ndepends-on: x`]), ["8:unknown_dependency"]],
    ["a dependency on itself", policyOf([`${A}\ndepends-on: a`]), ["8:self_dependency"]],
    [
      "a cycle",
      policyOf([`${A}\ndepends-on: c`, "id: c\noptional: false\nowner: person\ndepends-on: a"]),
      ["8:dependency_cycle", "17:dependency_cycle"],
    ],
    [
      "a required declaration that depends on an optional one",
      policyOf([`${A}\ndepends-on: b`, B]),
      ["8:required_depends_on_optional"],
    ],
    [
      "optional declarations of different owners that depend on each other",
      policyOf([
        `${B}\ndepends-on: o`,
        "id: o\noptional: true\nowner: organisation\ncategory: marketing",
      ]),
      ["8:dependency_owner_mismatch"],
    ],
    [
      "an optional declaration about public data",
      policyOf(["id: p\noptional: true\nowner: public\ncategory: marketing"]),
      ["8:public_optional"],
    ],
    [
      "an unknown category",
      policyOf(["id: p\noptional: true\nowner: person\ncategory: performance"]),
      ["8:unknown_category"],
    ],
    [
      "an optional declaration that is necessary",
      policyOf(["id: p\noptional: true\nowner: person\ncategory: necessary"]),
      ["8:optional_necessary"],
    ],
    [
      "an optional declaration in an added category that behaves like necessary",
      policyOf(
        ["id: p\noptional: true\nowner: person\ncategory: core"],
        "app: example\nlocale: en\ncategory: core = necessary",
      ),
      ["9:optional_necessary"],
    ],
    [
      "a base category added again",
      policyOf([A], "app: example\nlocale: en\ncategory: marketing = measurement"),
      ["1:reserved_category"],
    ],
    [
      "a declaration that applies where its dependency does not",
      policyOf([`${B}\ndepends-on: c`, `id: c\noptional: false\nowner: person\njurisdiction: EU`]),
      ["8:dependency_jurisdiction"],
    ],
    [
      "a malformed tag in a block",
      policyOf([A]).replace("Text.", "Text\n\n{{#if jurisdiction}}"),
      ["15:invalid_template"],
    ],
    [
      "a malformed tag in free text",
      policyOf([A]).replace("# Policy", "# Policy\n{{ x"),
      ["7:invalid_template"],
    ],
  ])("reports %s", (_name, source, expected) => {
    expect(codes(source)).toEqual(expected);
  });

  test("an optional declaration needs a text to consent to", () => {
    const source = policyOf([B]).replace("Text.\n", "");
    expect(codes(source)).toEqual(["8:optional_without_text"]);
  });

  test("a dependency may be narrower in words but not in places", () => {
    const within = policyOf([
      `${B}\njurisdiction: DE, US-CA\ndepends-on: c`,
      "id: c\noptional: false\nowner: person\njurisdiction: EEA, US",
    ]);
    expect(parsePrivacyMd(within).ok).toBe(true);
  });

  test("validatePolicy checks a model that did not come from a file", () => {
    const policy = examplePolicy();
    expect(validatePolicy(policy)).toEqual({ ok: true, policy });
    const broken = validatePolicy({ ...policy, body: policy.body.slice(0, 2), extra: 1 });
    expect(broken.ok).toBe(false);
    const unplaced = validatePolicy({ ...policy, body: policy.body.slice(0, 2) });
    expect(unplaced.ok ? [] : unplaced.issues.map((issue) => issue.code)).toEqual([
      "declaration_not_in_body",
    ]);
    const twice = validatePolicy({ ...policy, body: [...policy.body, { declaration: "account" }] });
    expect(twice.ok ? [] : twice.issues.map((issue) => issue.code)).toEqual([
      "body_duplicate_declaration",
    ]);
    const unknown = validatePolicy({ ...policy, body: [...policy.body, { declaration: "x" }] });
    expect(unknown.ok ? [] : unknown.issues.map((issue) => issue.code)).toEqual([
      "body_unknown_declaration",
    ]);
  });

  test("transitive dependencies", () => {
    const declarations = [
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["c", "a"] },
      { id: "c", dependsOn: [] },
    ];
    expect(transitiveDependencies(declarations, "a")).toEqual(["b", "c"]);
    expect(transitiveDependencies(declarations, "c")).toEqual([]);
  });
});

describe("formatPrivacyMd (§3)", () => {
  test("writes a file that parses to the same policy", () => {
    const policy = examplePolicy();
    const written = formatPrivacyMd(policy);
    expect(examplePolicy(written)).toEqual(policy);
    expect(formatPrivacyMd(examplePolicy(written))).toBe(written);
    expect(written).toContain('category: performance = measurement "Performance"');
    expect(written).toContain("jurisdiction: EU, US-CA");
    expect(written).toContain("scripts: cdn.analytics.example/tag/*.js");
  });
});

describe("hashes (§3)", () => {
  test("a block is normalised before it is hashed", async () => {
    expect(normalizeBlockText("\r\n a \t\r\nb  \n\n")).toBe(" a\nb");
    expect(normalizeBlockText("é")).toBe("é");
    expect(await hashBlock("a  \r\nb\n")).toBe(await hashBlock("a\nb"));
    expect(await hashBlock("Wir nutzen KI.\r\n\r\nZeile zweie\u0301  \n")).toBe(
      "sha256:25d51d567d72b333087de7fdf05067f089355b2b75382622942331f7fad1326e",
    );
    expect(await hashBlock("a\nb")).not.toBe(await hashBlock("a\n\nb"));
  });

  test("fixed vectors of the example, computed with a separate implementation", async () => {
    const hashes = await policyHashes(examplePolicy());
    expect(hashes).toEqual({
      root: "sha256:d0ee670c63b579513c7b2952d0904e1cb36f6c27704fe39ab8e3505aecc2cf83",
      declarations: {
        account: {
          definition: "sha256:18f703e4c9f721016f5ad056e863a834cdb63a813ae31c6ed94f6fda0856c09d",
          block: "sha256:8eb0c9d751ca2e6246513f78d3f2b315e9e9f4379967b0ee6341723ee01e2d76",
        },
        "performance-tracking": {
          definition: "sha256:f92f5c40e9441d515c4f1e60f738179c382fdca2eb7d79da6b93ee015ec7aa97",
          block: "sha256:c8c1326490eee31a201b557e329bbbe6d5b70ad6f7c53398d31854b7b2b78344",
        },
      },
    });
    const [intro] = examplePolicy().body;
    expect(await hashBlock(intro && "text" in intro ? intro.text : "")).toBe(
      "sha256:80fae873a4817051dc97d1862fa1ce2b79267fa3f6f1435b1862eb84b8744598",
    );
  });

  test("the definition hash covers everything but the text, in any order of the lists", async () => {
    const policy = examplePolicy();
    const [, tracking] = policy.declarations;
    if (!tracking) throw new Error("No declaration");
    const before = await hashDefinition(tracking);
    expect(await hashDefinition({ ...tracking, text: "other" })).toBe(before);
    expect(
      await hashDefinition({ ...tracking, jurisdiction: ["US-CA", "EU"], cookies: ["_perf_*"] }),
    ).toBe(before);
    for (const change of [
      { revision: 3 },
      { optional: false },
      { owner: "organisation" as const },
      { category: "marketing" },
      { jurisdiction: ["EU"] },
      { dependsOn: [] },
      { data: {} },
      { recipients: [] },
      { hosts: [] },
      { scripts: [] },
      { retention: "P91D" },
      { cookies: [] },
      { storage: [] },
    ]) {
      expect(await hashDefinition({ ...tracking, ...change }), JSON.stringify(change)).not.toBe(
        before,
      );
    }
    expect(Object.keys(declarationDefinition(tracking))).not.toContain("text");
  });

  test("the root changes with a text, a definition, a category, the order, app and locale", async () => {
    const policy = examplePolicy();
    const root = await hashPolicy(policy);
    const variants = [
      EXAMPLE_PRIVACY_MD.replace("Example Ltd", "Example GmbH"),
      EXAMPLE_PRIVACY_MD.replace("sign you in.", "sign you in!"),
      EXAMPLE_PRIVACY_MD.replace("retention: P2Y", "retention: P3Y"),
      EXAMPLE_PRIVACY_MD.replace("= measurement", "= marketing"),
      EXAMPLE_PRIVACY_MD.replace('"Performance"', '"Speed"'),
      EXAMPLE_PRIVACY_MD.replace("locale: en", "locale: en-GB"),
      EXAMPLE_PRIVACY_MD.replace("app: example", "app: other"),
    ];
    const roots = await Promise.all(variants.map((source) => hashPolicy(examplePolicy(source))));
    expect(new Set([root, ...roots]).size).toBe(variants.length + 1);
    const moved = { ...policy, body: [policy.body[1], policy.body[0], policy.body[2]] };
    expect(await hashPolicy(moved as typeof policy)).not.toBe(root);
  });

  test("the root does not change with formatting", async () => {
    const root = await hashPolicy(examplePolicy());
    const reformatted = EXAMPLE_PRIVACY_MD.replaceAll("\n", "\r\n")
      .replace("cookies: session", "cookies:   session  ")
      .replace("owner: person\r\ndata", "# a comment\r\nowner: person\r\n\r\ndata");
    expect(await hashPolicy(examplePolicy(reformatted))).toBe(root);
    expect(await hashPolicy(examplePolicy(formatPrivacyMd(examplePolicy())))).toBe(root);
  });

  test("a snapshot keeps the definition and the block hash, and gives both hashes back", async () => {
    const policy = examplePolicy();
    const [account, tracking] = await snapshotDeclarations(policy);
    expect(account?.id).toBe("account");
    expect(tracking && "text" in tracking).toBe(false);
    if (!tracking) throw new Error("No snapshot");
    expect(await snapshotHashes(tracking)).toEqual(
      (await policyHashes(policy)).declarations["performance-tracking"],
    );
  });
});

describe("declaration IDs as a type (§13)", () => {
  test("are the union of the IDs of a build's as-const data", () => {
    const build = {
      declarations: [{ id: "account" }, { id: "performance-tracking" }],
    } as const;
    const ids = ["a", "b"] as const;
    const fromBuild: DeclarationIdOf<typeof build> = "account";
    const fromDeclarations: DeclarationIdOf<typeof build.declarations> = "performance-tracking";
    const fromIds: DeclarationIdOf<typeof ids> = "b";
    // @ts-expect-error an ID the build does not have
    const wrong: DeclarationIdOf<typeof build> = "newsletter";
    expect([fromBuild, fromDeclarations, fromIds, wrong]).toHaveLength(4);
  });
});
