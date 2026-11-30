import * as v from "valibot";
import { describe, expect, test } from "vitest";
import { loadRegions, readGeneratedRegions } from "../scripts/generate-regions.mjs";
import {
  BASE_CATEGORIES,
  baseCategory,
  categoryOrder,
  EEA_COUNTRIES,
  EU_COUNTRIES,
  GENERATED_REGION_RULES,
  GPC_HEADER,
  gpcRefused,
  gpcSignal,
  isJurisdictionSelector,
  jurisdictionCode,
  JurisdictionSchema,
  jurisdictionSelectorProblem,
  jurisdictionWithin,
  matchesJurisdiction,
  REGION_RULES,
  REGION_SOURCE,
  RegionRuleSchema,
  resolveJurisdiction,
  UK_COUNTRIES,
  unknownJurisdiction,
} from "../src/index.ts";
import { DE, JP, UNKNOWN, US_CA } from "./fixtures.ts";

describe("regional rules (§8), generated from @c15t/schema", () => {
  test("the generated module is current (pnpm --filter @consentedge/schema regions)", async () => {
    const data = await loadRegions();
    expect(REGION_SOURCE).toEqual(data.source);
    expect([...EU_COUNTRIES]).toEqual(data.eu);
    expect([...EEA_COUNTRIES]).toEqual(data.eea);
    expect([...UK_COUNTRIES]).toEqual(data.uk);
    expect(JSON.parse(JSON.stringify(GENERATED_REGION_RULES))).toEqual(data.rules);
  });

  test("the header names the source, its version and licence, and what was left out", async () => {
    const generated = await readGeneratedRegions();
    const header = generated.slice(0, generated.indexOf("*/"));
    expect(header).toContain("@c15t/schema 3.2.0");
    expect(header).toContain("Apache-2.0");
    expect(header).toContain("NOTICE");
    for (const omitted of ["consent models", "prompts", "validity", "proof", "IAB"]) {
      expect(header).toContain(omitted);
    }
    expect(REGION_SOURCE.version).toBe("3.2.0");
  });

  test("only matchers, the GPC mapping and review data are taken", async () => {
    const generated = await readGeneratedRegions();
    for (const rule of REGION_RULES) {
      expect(Object.keys(rule).toSorted()).toEqual([
        "countries",
        "default",
        "fallback",
        "gpc",
        "id",
        "regions",
        "review",
        "upstream",
      ]);
      expect(v.is(RegionRuleSchema, rule), rule.id).toBe(true);
      for (const key of Object.keys(rule.review)) {
        expect(["status", "reviewedOn", "reviewBy", "sources"]).toContain(key);
      }
    }
    const body = generated.slice(generated.indexOf("*/"));
    expect(body).not.toMatch(
      /opt-out|choiceDays|storeIp|model:|prompt:|validity:|proof:|assumptions/,
    );
  });

  test("the rules that matter are there", () => {
    const byId = new Map(REGION_RULES.map((rule) => [rule.id, rule]));
    expect(byId.get("europe")?.fallback).toBe(true);
    expect(byId.get("europe")?.countries).toEqual(expect.arrayContaining(["DE", "GB", "GI", "NO"]));
    expect(byId.get("california")).toMatchObject({
      regions: ["US-CA"],
      gpc: ["measurement", "marketing"],
    });
    expect(byId.get("us-privacy-states")?.gpc).toEqual(["measurement", "marketing"]);
    expect(byId.get("quebec")?.regions).toEqual(["CA-QC"]);
    expect(byId.get("world")?.default).toBe(true);
    expect(REGION_RULES.filter((rule) => rule.fallback)).toHaveLength(1);
    expect(REGION_RULES.map((rule) => rule.id)).toEqual(
      REGION_RULES.map((rule) => rule.id).toSorted(),
    );
    expect(EU_COUNTRIES).toHaveLength(34);
    expect(EEA_COUNTRIES).toEqual(expect.arrayContaining(["IS", "LI", "NO"]));
  });
});

describe("resolveJurisdiction (§8)", () => {
  test.each<[string | null | undefined, string | null | undefined, unknown]>([
    ["DE", undefined, { country: "DE", region: null, rule: "europe", gpc: [] }],
    [" de ", "BY", { country: "DE", region: "DE-BY", rule: "europe", gpc: [] }],
    ["GB", "ENG", { country: "GB", region: "GB-ENG", rule: "europe", gpc: [] }],
    [
      "US",
      "CA",
      { country: "US", region: "US-CA", rule: "california", gpc: ["measurement", "marketing"] },
    ],
    [
      "US",
      "US-CA",
      { country: "US", region: "US-CA", rule: "california", gpc: ["measurement", "marketing"] },
    ],
    [
      "US",
      "va",
      {
        country: "US",
        region: "US-VA",
        rule: "us-privacy-states",
        gpc: ["measurement", "marketing"],
      },
    ],
    ["US", "WY", { country: "US", region: "US-WY", rule: "world", gpc: [] }],
    ["CA", "QC", { country: "CA", region: "CA-QC", rule: "quebec", gpc: [] }],
    ["CA", "ON", { country: "CA", region: "CA-ON", rule: "canada", gpc: [] }],
    ["JP", "13", { country: "JP", region: "JP-13", rule: "japan", gpc: [] }],
    ["ZZ", null, { country: "ZZ", region: null, rule: "world", gpc: [] }],
  ])("%j %j", (country, region, expected) => {
    expect(resolveJurisdiction({ country, region })).toEqual(expected);
  });

  test.each([undefined, null, "", "XX", "T1", "Germany", "D", "1A"])(
    "an unknown location (%j) gets the strictest rule and reads as the European Union",
    (country) => {
      const jurisdiction = resolveJurisdiction({ country, region: "CA" });
      // For the signal the strictest reading is every category some rule names.
      expect(jurisdiction).toEqual({
        country: null,
        region: null,
        rule: "europe",
        gpc: ["measurement", "marketing"],
      });
      expect(matchesJurisdiction(["EU"], jurisdiction)).toBe(true);
    },
  );

  test("a country whose rules are regional, without a region, gets the strictest rule", () => {
    expect(resolveJurisdiction({ country: "US" })).toEqual({
      country: "US",
      region: null,
      rule: "europe",
      gpc: ["measurement", "marketing"],
    });
    expect(resolveJurisdiction({ country: "CA", region: "not a region" }).rule).toBe("europe");
  });

  test("a deployment's own list is used in its order", () => {
    const own = [
      {
        ...REGION_RULES[0],
        id: "mine",
        countries: ["DE"],
        regions: [],
        fallback: false,
        gpc: ["marketing" as const],
      },
      ...REGION_RULES,
    ];
    expect(resolveJurisdiction({ country: "DE" }, own as typeof REGION_RULES)).toMatchObject({
      rule: "mine",
      gpc: ["marketing"],
    });
    expect(resolveJurisdiction({ country: "DE" }, [])).toEqual({
      country: "DE",
      region: null,
      rule: null,
      gpc: [],
    });
    expect(unknownJurisdiction([]).rule).toBeNull();
  });

  test("a jurisdiction has a schema and a code for records", () => {
    for (const jurisdiction of [DE, US_CA, JP, UNKNOWN]) {
      expect(v.is(JurisdictionSchema, jurisdiction)).toBe(true);
    }
    expect(jurisdictionCode(DE)).toBe("DE");
    expect(jurisdictionCode(US_CA)).toBe("US-CA");
    expect(jurisdictionCode(UNKNOWN)).toBeUndefined();
  });
});

describe("jurisdiction selectors (§3, §8)", () => {
  test("EU, EEA, a country or a region", () => {
    for (const good of ["EU", "EEA", "DE", "GB", "US-CA", "CA-QC", "JP-13"]) {
      expect(isJurisdictionSelector(good)).toBe(true);
    }
    for (const bad of ["", "eu", "Europe", "USA", "US-", "US-CALI", "US_CA", "*"]) {
      expect(isJurisdictionSelector(bad)).toBe(false);
    }
    expect(jurisdictionSelectorProblem("UK")).toContain("GB");
  });

  test.each<[string[], string, string | undefined, boolean]>([
    [[], "JP", undefined, true],
    [["EU"], "DE", undefined, true],
    [["EU"], "NO", undefined, false],
    [["EEA"], "NO", undefined, true],
    [["EU"], "GB", undefined, false],
    [["GB"], "GB", "ENG", true],
    [["US"], "US", "CA", true],
    [["US-CA"], "US", "CA", true],
    [["US-CA"], "US", "NY", false],
    [["US-CA"], "US", undefined, false],
    [["EU", "US-CA"], "US", "CA", true],
    [["EU", "US-CA"], "JP", undefined, false],
  ])("%j covers %s %s: %s", (selectors, country, region, expected) => {
    expect(matchesJurisdiction(selectors, resolveJurisdiction({ country, region }))).toBe(expected);
  });

  test("an unknown location is covered by EU and EEA, and by nothing more specific", () => {
    expect(matchesJurisdiction([], UNKNOWN)).toBe(true);
    expect(matchesJurisdiction(["EU"], UNKNOWN)).toBe(true);
    expect(matchesJurisdiction(["EEA"], UNKNOWN)).toBe(true);
    expect(matchesJurisdiction(["DE"], UNKNOWN)).toBe(false);
    expect(matchesJurisdiction(["US-CA"], UNKNOWN)).toBe(false);
  });

  test.each<[string[], string[], boolean]>([
    [["DE"], [], true],
    [[], [], true],
    [[], ["EU"], false],
    [["DE"], ["EU"], true],
    [["DE", "FR"], ["EU"], true],
    [["DE", "NO"], ["EU"], false],
    [["DE", "NO"], ["EEA"], true],
    [["EU"], ["EEA"], true],
    [["EEA"], ["EU"], false],
    [["US-CA"], ["US"], true],
    [["US"], ["US-CA"], false],
    [["DE-BY"], ["EU"], true],
    [["EU"], ["DE"], false],
    [["DE", "US-CA"], ["EU", "US"], true],
  ])("%j within %j: %s", (narrower, wider, expected) => {
    expect(jurisdictionWithin(narrower, wider)).toBe(expected);
  });
});

describe("categories (§3)", () => {
  test("five base categories; an added one names the base it behaves like", () => {
    expect(BASE_CATEGORIES).toEqual([
      "necessary",
      "functionality",
      "experience",
      "measurement",
      "marketing",
    ]);
    const added = [{ id: "performance", base: "measurement" as const }];
    expect(baseCategory("marketing")).toBe("marketing");
    expect(baseCategory("performance", added)).toBe("measurement");
    expect(baseCategory("performance")).toBeUndefined();
    expect(categoryOrder(added)).toEqual([
      "necessary",
      "functionality",
      "experience",
      "measurement",
      "performance",
      "marketing",
    ]);
  });
});

describe("Global Privacy Control (§8)", () => {
  const declarations = [
    { id: "account", optional: false, category: "necessary" },
    { id: "ads", optional: true, category: "marketing" },
    { id: "chat", optional: true, category: "functionality" },
    { id: "perf", optional: true, category: "performance" },
    { id: "required-stats", optional: false, category: "measurement" },
  ];
  const categories = [{ id: "performance", base: "measurement" as const }];

  test("the signal is the header Sec-GPC: 1", () => {
    expect(GPC_HEADER).toBe("Sec-GPC");
    expect(gpcSignal(new Headers({ "Sec-GPC": "1" }))).toBe(true);
    expect(gpcSignal(new Headers({ "sec-gpc": " 1 " }))).toBe(true);
    expect(gpcSignal(new Headers({ "Sec-GPC": "0" }))).toBe(false);
    expect(gpcSignal(new Headers({ "Sec-GPC": "true" }))).toBe(false);
    expect(gpcSignal(new Headers())).toBe(false);
  });

  test("refuses the optional declarations of the jurisdiction's categories", () => {
    const input = { signal: true, jurisdiction: US_CA, declarations, categories };
    expect(gpcRefused(input)).toEqual(["ads", "perf"]);
  });

  test("an added category behaves like its base; an unknown one is not refused", () => {
    expect(gpcRefused({ signal: true, jurisdiction: US_CA, declarations })).toEqual(["ads"]);
  });

  test("refuses nothing without the signal, or where the rule maps none", () => {
    expect(gpcRefused({ signal: false, jurisdiction: US_CA, declarations, categories })).toEqual(
      [],
    );
    expect(gpcRefused({ signal: true, jurisdiction: DE, declarations, categories })).toEqual([]);
  });

  test("for an unknown location the signal refuses what it refuses anywhere", () => {
    expect(gpcRefused({ signal: true, jurisdiction: UNKNOWN, declarations, categories })).toEqual(
      gpcRefused({ signal: true, jurisdiction: US_CA, declarations, categories }),
    );
    expect(gpcRefused({ signal: false, jurisdiction: UNKNOWN, declarations, categories })).toEqual(
      [],
    );
  });

  test("a declaration the party switched on while the signal was set is not refused", () => {
    const input = { signal: true, jurisdiction: US_CA, declarations, categories };
    expect(
      gpcRefused({
        ...input,
        grants: {
          ads: { state: "granted", gpc: true },
          perf: { state: "granted" },
        },
      }),
    ).toEqual(["perf"]);
    expect(gpcRefused({ ...input, grants: { ads: { state: "withdrawn", gpc: true } } })).toEqual([
      "ads",
      "perf",
    ]);
  });
});
