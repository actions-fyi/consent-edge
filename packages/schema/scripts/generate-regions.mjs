/**
 * Writes `src/regions.generated.ts` from the pinned dev dependency `@c15t/schema`.
 * Run with `pnpm --filter @consentedge/schema regions`; a test fails when the file is stale.
 *
 * Only this is taken from the package: the country and region lists of each regional rule, the
 * Global Privacy Control category mapping, and the sources and review data. Everything else is
 * left out (see the header this script writes).
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const PACKAGE = new URL("../node_modules/@c15t/schema/", import.meta.url);
const OUTPUT = new URL("../src/regions.generated.ts", import.meta.url);

/** The suffixes by which the package names the variants of one region. */
const VARIANT_SUFFIX = /_(?:opt_in|opt_out_no_prompt|opt_out|iab|statistics|none)$/;
const BASE_CATEGORIES = ["necessary", "functionality", "experience", "measurement", "marketing"];

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function unique(values) {
  return [...new Set(values)];
}

function fail(message) {
  throw new Error(`generate-regions: ${message}`);
}

function codes(values, pattern, what) {
  for (const value of values) if (!pattern.test(value)) fail(`unexpected ${what}: ${value}`);
  return unique(values).toSorted(compare);
}

/** One rule of the package, reduced to what is taken. */
function reduce(rule) {
  const match = rule.match ?? {};
  const known = new Set(["countries", "regions", "fallback", "isDefault", "regionFallbacks"]);
  for (const key of Object.keys(match)) if (!known.has(key)) fail(`unknown matcher ${key}`);
  if (match.regionFallbacks?.length) fail("regionFallbacks is not mapped");
  const gpc = rule.privacySignals?.gpc?.denyCategories ?? [];
  for (const category of gpc) {
    if (!BASE_CATEGORIES.includes(category)) fail(`unknown category ${category}`);
  }
  const review = rule.review ?? {};
  if (review.status !== "reviewed" && review.status !== "pending") fail("unknown review status");
  return {
    upstream: rule.id,
    countries: codes(match.countries ?? [], /^[A-Z]{2}$/, "country"),
    regions: codes(
      (match.regions ?? []).map((region) => `${region.country}-${region.region}`),
      /^[A-Z]{2}-[A-Z0-9]{1,3}$/,
      "region",
    ),
    fallback: match.fallback === true,
    default: match.isDefault === true,
    gpc,
    review,
  };
}

function matchKey(rule) {
  return JSON.stringify([rule.countries, rule.regions, rule.fallback, rule.default]);
}

function earliest(dates) {
  return dates.filter((date) => typeof date === "string").toSorted(compare)[0];
}

/** The data of the generated module. */
export async function loadRegions() {
  const manifest = JSON.parse(await readFile(new URL("package.json", PACKAGE), "utf8"));
  const presets = await import(new URL("dist/shared/policy-rule-presets.js", PACKAGE).href);
  const runtime = await import(new URL("dist/shared/policy-runtime.js", PACKAGE).href);

  const groups = new Map();
  for (const name of Object.keys(presets.policyRulePresets).toSorted(compare)) {
    const rule = reduce(presets.policyRulePresets[name]());
    const id = rule.upstream.replace(VARIANT_SUFFIX, "").replaceAll("_", "-");
    if (!/^[a-z][a-z0-9-]*$/.test(id)) fail(`unexpected rule id ${rule.upstream}`);
    groups.set(id, [...(groups.get(id) ?? []), rule]);
  }

  const rules = [...groups.keys()].toSorted(compare).map((id) => {
    const variants = groups.get(id);
    if (unique(variants.map(matchKey)).length !== 1) fail(`variants of ${id} match differently`);
    const [first] = variants;
    const reviewedOn = earliest(variants.map((rule) => rule.review.reviewedOn));
    const reviewBy = earliest(variants.map((rule) => rule.review.reviewBy));
    return {
      id,
      countries: first.countries,
      regions: first.regions,
      fallback: first.fallback,
      default: first.default,
      gpc: BASE_CATEGORIES.filter((category) =>
        variants.some((rule) => rule.gpc.includes(category)),
      ),
      review: {
        status: variants.every((rule) => rule.review.status === "reviewed")
          ? "reviewed"
          : "pending",
        ...(reviewedOn === undefined ? {} : { reviewedOn }),
        ...(reviewBy === undefined ? {} : { reviewBy }),
        sources: unique(variants.flatMap((rule) => rule.review.sources ?? [])),
      },
      upstream: variants.map((rule) => rule.upstream).toSorted(compare),
    };
  });
  if (rules.filter((rule) => rule.fallback).length !== 1) fail("expected one fallback rule");

  return {
    source: {
      package: manifest.name,
      version: manifest.version,
      license: manifest.license,
      repository: manifest.repository.url.replace(/^git\+/, "").replace(/\.git$/, ""),
      file: "packages/schema/src/shared/policy-rule-presets.ts",
      dataset: runtime.POLICY_MATCH_DATASET_VERSION,
    },
    eu: codes(runtime.EU_COUNTRY_CODES, /^[A-Z]{2}$/, "country"),
    eea: codes(runtime.EEA_COUNTRY_CODES, /^[A-Z]{2}$/, "country"),
    uk: codes(runtime.UK_COUNTRY_CODES, /^[A-Z]{2}$/, "country"),
    rules,
  };
}

/** The text of the generated module as it is on disk. */
export async function readGeneratedRegions() {
  return readFile(OUTPUT, "utf8");
}

/** Prints a value the way the formatter keeps it: objects open, lists on one line when they fit. */
function print(value, indent) {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => print(item, indent + 2));
    const line = `[${items.join(", ")}]`;
    if (!line.includes("\n") && pad.length + line.length <= 80) return line;
    return `[\n${items.map((item) => `${pad}  ${item},\n`).join("")}${pad}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).map(
      ([key, item]) => `${pad}  ${key}: ${print(item, indent + 2)},\n`,
    );
    return `{\n${entries.join("")}${pad}}`;
  }
  return JSON.stringify(value);
}

/** The text of the generated module. */
export async function renderRegions() {
  const data = await loadRegions();
  const { source } = data;
  return `/**
 * Regional rules: where each applies, which categories Global Privacy Control refuses there, and
 * the sources and review data (protocol §8, "Jurisdictions").
 *
 * GENERATED by \`scripts/generate-regions.mjs\`. Do not edit; run
 * \`pnpm --filter @consentedge/schema regions\`.
 *
 * Source: the policy rule presets of ${source.package} ${source.version}
 * (${source.repository}, \`${source.file}\`),
 * licensed under ${source.license}. Match dataset ${source.dataset}. See the NOTICE file at the root of
 * this repository.
 *
 * Taken: the country and region lists of each rule, the Global Privacy Control category
 * mapping, and the sources and review status and dates. Variants of one region (opt-in, opt-out,
 * IAB, statistics) are merged into one rule; \`upstream\` names them.
 *
 * Left out: consent models (opt-in, opt-out, none, IAB TCF), prompts and notices, validity
 * periods, proof settings (IP address, user agent, language), categories and scope modes, rights
 * settings, interface texts, legacy material, and the review assumptions, which describe those.
 */

/** Where the data comes from. */
export const REGION_SOURCE = ${print(source, 0)} as const;

/** The member states of the European Union and the territories geolocated apart from them. */
export const EU_COUNTRIES = ${print(data.eu, 0)} as const;

/** The European Economic Area: {@link EU_COUNTRIES}, Iceland, Liechtenstein and Norway. */
export const EEA_COUNTRIES = ${print(data.eea, 0)} as const;

/** The United Kingdom. */
export const UK_COUNTRIES = ${print(data.uk, 0)} as const;

/** The regional rules, sorted by ID. */
export const GENERATED_REGION_RULES = ${print(data.rules, 0)} as const;
`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = await renderRegions();
  await writeFile(OUTPUT, text);
  process.stdout.write(`wrote ${fileURLToPath(OUTPUT)}\n`);
}
