/**
 * Locale and region tags used by policy versions, sections and event context (protocol §5, §6).
 */
import * as v from "valibot";

/** Valibot schema for a locale: a BCP 47 language tag in its common shape, e.g. `de`, `en-GB`. */
export const LocaleSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/, "Expected a locale such as de or en-GB"),
);

/**
 * Valibot schema for a region: two capital letters (an ISO 3166-1 alpha-2 code, or `EU`),
 * optionally followed by `-` and a subdivision of 1 to 3 capital letters or digits.
 */
export const RegionSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Z]{2}(?:-[A-Z0-9]{1,3})?$/, "Expected a region such as EU, DE or US-CA"),
);
