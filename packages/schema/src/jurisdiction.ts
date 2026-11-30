/**
 * Jurisdictions: where a visitor is, which regional rule covers the place, and which places a
 * declaration applies to (protocol §8, "Jurisdictions").
 */
import * as v from "valibot";
import { BaseCategorySchema, type BaseCategory } from "./category.ts";
import { RegionSchema } from "./locale.ts";
import { EEA_COUNTRIES, EU_COUNTRIES, GENERATED_REGION_RULES } from "./regions.generated.ts";

const COUNTRY = /^[A-Z]{2}$/;
const REGION = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Valibot schema for the review data of a regional rule. */
export const RegionReviewSchema = v.object({
  status: v.picklist(["reviewed", "pending"]),
  reviewedOn: v.exactOptional(v.pipe(v.string(), v.regex(DATE))),
  reviewBy: v.exactOptional(v.pipe(v.string(), v.regex(DATE))),
  sources: v.array(v.pipe(v.string(), v.url())),
});

/**
 * Valibot schema for a regional rule (protocol §8): the places it covers, the categories Global
 * Privacy Control refuses there, and its review data. A deployment may use its own list.
 */
export const RegionRuleSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[a-z][a-z0-9-]{0,63}$/)),
  /** ISO 3166-1 alpha-2 codes. */
  countries: v.array(v.pipe(v.string(), v.regex(COUNTRY))),
  /** Country and subdivision, e.g. `US-CA`. */
  regions: v.array(v.pipe(v.string(), v.regex(REGION))),
  /** The rule for an unknown location: the strictest one. */
  fallback: v.boolean(),
  /** The rule for a known location no other rule covers. */
  default: v.boolean(),
  /** The base categories the Global Privacy Control signal refuses. */
  gpc: v.array(BaseCategorySchema),
  review: RegionReviewSchema,
  /** The rules of the source package this one was made from. */
  upstream: v.exactOptional(v.array(v.string())),
});
/** A regional rule. */
export interface RegionRule {
  readonly id: string;
  readonly countries: readonly string[];
  readonly regions: readonly string[];
  readonly fallback: boolean;
  readonly default: boolean;
  readonly gpc: readonly BaseCategory[];
  readonly review: {
    readonly status: "reviewed" | "pending";
    readonly reviewedOn?: string;
    readonly reviewBy?: string;
    readonly sources: readonly string[];
  };
  readonly upstream?: readonly string[];
}

/** The regional rules consentedge ships, sorted by ID (see `regions.generated.ts`). */
export const REGION_RULES: readonly RegionRule[] = GENERATED_REGION_RULES;

/** Valibot schema for a resolved jurisdiction (protocol §8). */
export const JurisdictionSchema = v.object({
  /** ISO 3166-1 alpha-2 code; `null` when the location is unknown. */
  country: v.nullable(v.pipe(v.string(), v.regex(COUNTRY))),
  /** Country and subdivision, e.g. `US-CA`; `null` when unknown. */
  region: v.nullable(v.pipe(v.string(), v.regex(REGION))),
  /** The ID of the regional rule that covers the place; `null` when none does. */
  rule: v.nullable(v.string()),
  /** The base categories Global Privacy Control refuses under that rule. */
  gpc: v.array(BaseCategorySchema),
});
/** Where a visitor is, and the regional rule that covers the place. */
export type Jurisdiction = v.InferOutput<typeof JurisdictionSchema>;

/** What the middleware knows of a visitor's location, e.g. from Cloudflare's `request.cf`. */
export interface VisitorLocation {
  /** ISO 3166-1 alpha-2 country code. */
  country?: string | null | undefined;
  /** Subdivision code, with or without the country: `CA` or `US-CA`. */
  region?: string | null | undefined;
}

/** Country codes that say the location is not known: `XX` (unknown) and `T1` (Tor). */
export const UNKNOWN_COUNTRY_CODES = ["XX", "T1"] as const;

/**
 * Resolves a visitor's jurisdiction from country and region codes (protocol §8).
 *
 * 1. The country is trimmed and upper-cased. If it is missing, not two letters, or one of
 *    {@link UNKNOWN_COUNTRY_CODES}, the location is unknown: `country` and `region` are `null`
 *    and the rule is the first with `fallback`, the strictest. For Global Privacy Control the
 *    strictest reading is the other way round: the visitor may be in any place, so `gpc` is the
 *    union of the `gpc` categories of all rules, in list order.
 * 2. The region is trimmed and upper-cased; a leading `<country>-` is accepted. A region that is
 *    not 1 to 3 letters or digits is ignored.
 * 3. The rule is the first in list order that names the region; otherwise the first that names
 *    the country; otherwise, when the region is unknown and some rule names a region of the
 *    country, the fallback rule, with the union of `gpc` as for an unknown location; otherwise
 *    the first with `default`; otherwise none.
 */
export function resolveJurisdiction(
  location: VisitorLocation,
  rules: readonly RegionRule[] = REGION_RULES,
): Jurisdiction {
  const fallback = rules.find((rule) => rule.fallback);
  const result = (
    country: string | null,
    region: string | null,
    rule: RegionRule | undefined,
  ): Jurisdiction => ({ country, region, rule: rule?.id ?? null, gpc: [...(rule?.gpc ?? [])] });
  // Where the place is not known, the signal refuses what it refuses anywhere.
  const anywhere = (country: string | null): Jurisdiction => ({
    ...result(country, null, fallback),
    gpc: [...new Set(rules.flatMap((rule) => rule.gpc))],
  });

  const country = (location.country ?? "").trim().toUpperCase();
  if (!COUNTRY.test(country) || (UNKNOWN_COUNTRY_CODES as readonly string[]).includes(country)) {
    return anywhere(null);
  }
  let code = (location.region ?? "").trim().toUpperCase();
  if (code.startsWith(`${country}-`)) code = code.slice(3);
  const region = /^[A-Z0-9]{1,3}$/.test(code) ? `${country}-${code}` : null;

  if (region !== null) {
    const byRegion = rules.find((rule) => rule.regions.includes(region));
    if (byRegion) return result(country, region, byRegion);
  }
  const byCountry = rules.find((rule) => rule.countries.includes(country));
  if (byCountry) return result(country, region, byCountry);
  if (
    region === null &&
    rules.some((rule) => rule.regions.some((entry) => entry.startsWith(`${country}-`)))
  ) {
    return anywhere(country);
  }
  return result(
    country,
    region,
    rules.find((rule) => rule.default),
  );
}

/** The jurisdiction of an unknown location: the strictest rule. */
export function unknownJurisdiction(rules: readonly RegionRule[] = REGION_RULES): Jurisdiction {
  return resolveJurisdiction({}, rules);
}

/**
 * The code a record keeps of a jurisdiction (an event's `context.region`): the region if known,
 * otherwise the country, otherwise `undefined`.
 */
export function jurisdictionCode(jurisdiction: Jurisdiction): string | undefined {
  const code = jurisdiction.region ?? jurisdiction.country ?? undefined;
  return code !== undefined && v.is(RegionSchema, code) ? code : undefined;
}

/** A jurisdiction selector: `EU`, `EEA`, a country such as `DE`, or a region such as `US-CA`. */
export type JurisdictionSelector = string;

/** The selectors that name a group of countries. */
export const JURISDICTION_GROUPS: Readonly<Record<string, readonly string[]>> = {
  EU: EU_COUNTRIES,
  EEA: EEA_COUNTRIES,
};

/**
 * Says why a string is not a jurisdiction selector, or `null` if it is one (protocol §3):
 * `EU`, `EEA`, two capital letters (an ISO 3166-1 alpha-2 country), or a country, `-` and 1 to 3
 * capital letters or digits (an ISO 3166-2 subdivision). `UK` is refused: the code is `GB`.
 */
export function jurisdictionSelectorProblem(value: string): string | null {
  if (value === "UK") return "The country code of the United Kingdom is GB";
  if (Object.hasOwn(JURISDICTION_GROUPS, value) || COUNTRY.test(value) || REGION.test(value)) {
    return null;
  }
  return "Expected EU, EEA, a country such as DE or a region such as US-CA";
}

/** True for a well-formed jurisdiction selector. */
export function isJurisdictionSelector(value: unknown): value is JurisdictionSelector {
  return typeof value === "string" && jurisdictionSelectorProblem(value) === null;
}

/** Valibot schema for a jurisdiction selector (protocol §3). */
export const JurisdictionSelectorSchema = v.pipe(
  v.string(),
  v.check((value: string) => isJurisdictionSelector(value), "Expected a jurisdiction selector"),
);

function selects(selector: JurisdictionSelector, jurisdiction: Jurisdiction): boolean {
  const group = Object.hasOwn(JURISDICTION_GROUPS, selector)
    ? JURISDICTION_GROUPS[selector]
    : undefined;
  if (group) return jurisdiction.country === null || group.includes(jurisdiction.country);
  if (selector.includes("-")) return jurisdiction.region === selector;
  return jurisdiction.country === selector;
}

/**
 * True when a list of selectors covers a jurisdiction (protocol §8).
 *
 * - An empty list covers every jurisdiction.
 * - `EU` and `EEA` cover the countries of the group, and the unknown location, which is treated
 *   as the European Union.
 * - A country covers that country, whatever the region. A region covers exactly that region.
 * - Otherwise the list covers the jurisdiction when one of its selectors does.
 */
export function matchesJurisdiction(
  selectors: readonly JurisdictionSelector[],
  jurisdiction: Jurisdiction,
): boolean {
  return selectors.length === 0 || selectors.some((selector) => selects(selector, jurisdiction));
}

function selectorWithin(selector: JurisdictionSelector, wider: JurisdictionSelector): boolean {
  if (selector === wider) return true;
  const widerGroup = Object.hasOwn(JURISDICTION_GROUPS, wider)
    ? JURISDICTION_GROUPS[wider]
    : undefined;
  const group = Object.hasOwn(JURISDICTION_GROUPS, selector)
    ? JURISDICTION_GROUPS[selector]
    : undefined;
  if (group) return widerGroup !== undefined && group.every((code) => widerGroup.includes(code));
  const country = selector.slice(0, 2);
  return widerGroup ? widerGroup.includes(country) : wider === country;
}

/**
 * True when every place the `narrower` selectors cover is covered by the `wider` ones
 * (protocol §3, rule on dependencies). An empty list covers every place.
 */
export function jurisdictionWithin(
  narrower: readonly JurisdictionSelector[],
  wider: readonly JurisdictionSelector[],
): boolean {
  if (wider.length === 0) return true;
  if (narrower.length === 0) return false;
  return narrower.every((selector) => wider.some((entry) => selectorWithin(selector, entry)));
}
