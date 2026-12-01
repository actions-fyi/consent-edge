/**
 * The settings of a site as core keeps them and the middleware applies them (protocol §11,
 * "Site settings"): the validity of a consent and the ask-again lead, the mode of the
 * Content-Security-Policy, the regional rules chosen for the site and the deployment's rights
 * sections.
 */
import * as v from "valibot";
import { DEFAULT_ASK_AGAIN_LEAD, DEFAULT_CONSENT_VALIDITY } from "../consent.ts";
import { DurationSchema, durationSeconds } from "../duration.ts";
import { CSP_MODES } from "../enforcement.ts";
import {
  JurisdictionSelectorSchema,
  matchesJurisdiction,
  REGION_RULES,
  type RegionRule,
} from "../jurisdiction.ts";
import { LocaleSchema } from "../locale.ts";
import type { RightsSection } from "../render.ts";
import { templateVariables, VariableValuesSchema, type VariableValues } from "../template.ts";

/**
 * Valibot schema for a rights section of a deployment (protocol §4): where it applies and what
 * it says.
 */
export const RightsSectionSettingSchema = v.strictObject({
  /** Jurisdiction selectors (`EU`, `DE`, `US-CA`); empty means everywhere. */
  jurisdiction: v.pipe(v.array(JurisdictionSelectorSchema), v.maxLength(100)),
  /** The locale the text is written in; `null` fits every policy locale. */
  locale: v.nullable(LocaleSchema),
  /** The Markdown of the section. It may use template variables. */
  markdown: v.pipe(v.string(), v.minLength(1), v.maxLength(20_000)),
});
/** A rights section of a deployment. */
export type RightsSectionSetting = v.InferOutput<typeof RightsSectionSettingSchema>;

/**
 * Says why the two periods of a site do not fit together, or `null` if they do (protocol §7):
 * the validity is longer than nothing, and the ask-again lead is shorter than the validity.
 * Core checks a change of the settings with it.
 */
export function periodsProblem(periods: { validity: string; askAgainLead: string }): string | null {
  const validity = durationSeconds(periods.validity);
  if (validity <= 0) return "The validity must be longer than nothing";
  return durationSeconds(periods.askAgainLead) < validity
    ? null
    : "The ask-again lead must be shorter than the validity";
}

/**
 * The settings the middleware uses until core has answered once (protocol §11): the default
 * validity and ask-again lead, `report-only`, every regional rule, no rights section.
 */
export const DEFAULT_SITE_SETTINGS = {
  validity: DEFAULT_CONSENT_VALIDITY,
  askAgainLead: DEFAULT_ASK_AGAIN_LEAD,
  cspMode: "report-only",
  regionRules: null,
  rightsSections: [],
  rightsVariables: {},
} as const satisfies SiteSettingsShape;

/** The members of the site settings, as plain types. */
interface SiteSettingsShape {
  validity: string;
  askAgainLead: string;
  cspMode: (typeof CSP_MODES)[number];
  regionRules: readonly string[] | null;
  rightsSections: readonly RightsSectionSetting[];
  rightsVariables: Readonly<Record<string, string>>;
}

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/settings`: what an administrator set
 * for the site. The middleware decides with these values; core computes consent states with the
 * same ones, so a consent expires at the same moment for both. The ask-again lead is shorter
 * than the validity.
 */
export const SiteSettingsSchema = v.pipe(
  v.object({
    /** How long a consent lasts: an ISO 8601 duration (protocol §7). The hard expiry. */
    validity: DurationSchema,
    /**
     * How long before the expiry the party is asked again: an ISO 8601 duration (protocol §7).
     * Until it answers, the old consent keeps counting.
     */
    askAgainLead: DurationSchema,
    /** `report-only` or `enforce` (protocol §12). */
    cspMode: v.picklist(CSP_MODES),
    /** The IDs of the regional rules chosen for the site; `null` for all (protocol §8). */
    regionRules: v.nullable(v.array(v.string())),
    /** The deployment's rights sections, in the order they are tried (protocol §4). */
    rightsSections: v.array(RightsSectionSettingSchema),
    /**
     * The values of the variables the rights sections use, from the deployment's settings as they
     * are now. Rights sections are not part of a policy version, so their values are not either.
     */
    rightsVariables: VariableValuesSchema,
  }),
  v.check(
    (settings) => periodsProblem(settings) === null,
    "The ask-again lead must be shorter than the validity",
  ),
);
/** Response body of `GET /v1/apps/{app}/settings`. */
export type SiteSettings = v.InferOutput<typeof SiteSettingsSchema>;

/**
 * The regional rules chosen for a site (protocol §8): those of `rules` whose ID is in `chosen`,
 * in the order of `rules`; all of them when `chosen` is `null`.
 */
export function chosenRegionRules(
  chosen: readonly string[] | null,
  rules: readonly RegionRule[] = REGION_RULES,
): readonly RegionRule[] {
  if (chosen === null) return rules;
  const ids = new Set(chosen);
  return rules.filter((rule) => ids.has(rule.id));
}

/**
 * The rights hook of `renderPolicy` (protocol §4) from a deployment's rights sections: the first
 * section whose jurisdiction covers the visitor's and whose locale fits the policy's. A
 * section's locale fits when it is the policy's, or its language, or when the section has none.
 * `fallback` is asked when no section fits.
 */
export function rightsSectionOf(
  sections: readonly RightsSectionSetting[],
  fallback?: RightsSection,
): RightsSection {
  return (jurisdiction, locale) => {
    const language = locale.split("-")[0];
    const section = sections.find(
      (entry) =>
        (entry.locale === null || entry.locale === locale || entry.locale === language) &&
        matchesJurisdiction(entry.jurisdiction, jurisdiction),
    );
    return section?.markdown ?? fallback?.(jurisdiction, locale) ?? null;
  };
}

/**
 * The variables a policy version is rendered with (protocol §4): the values it was approved
 * with, and, for names only the deployment's rights sections use, the deployment's current
 * values. A name the version was approved with keeps its approved value.
 */
export function renderVariables(
  approved: Readonly<Record<string, string>> | null | undefined,
  rightsVariables: Readonly<Record<string, string>>,
): Record<string, string> {
  return { ...rightsVariables, ...approved };
}

/**
 * The values of the variables a deployment's rights sections use, taken from `values`, and the
 * names that have none there (protocol §4). Both sorted by name.
 */
export function rightsVariablesOf(
  sections: readonly Pick<RightsSectionSetting, "markdown">[],
  values: Readonly<Record<string, string>>,
): { variables: VariableValues; missing: string[] } {
  const names = [...new Set(sections.flatMap((section) => templateVariables(section.markdown)))];
  const variables: VariableValues = {};
  const missing: string[] = [];
  for (const name of names.toSorted()) {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) missing.push(name);
    else variables[name] = value;
  }
  return { variables, missing };
}
