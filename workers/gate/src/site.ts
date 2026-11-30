/**
 * The settings of the site (protocol §11, "Site settings"): what an administrator set in core's
 * dashboard. Core is the one place they are kept; the middleware reads them like the policy in
 * force, through its cache, so that a consent expires at the same moment for both and a switch
 * in the dashboard changes what the site does.
 */
import {
  buildPath,
  chosenRegionRules,
  consentValidityMs,
  DEFAULT_CONSENT_VALIDITY,
  REGION_RULES,
  ROUTES,
  SiteSettingsSchema,
  type CspMode,
  type RegionRule,
  type RightsSectionSetting,
  type SiteSettings,
} from "@consentedge/schema";
import * as v from "valibot";
import { cached } from "./cache.ts";
import { callCore, CoreError } from "./core-client.ts";
import type { Runtime } from "./runtime.ts";

/** The site settings as the middleware decides with them. */
export interface Site {
  /** How long a consent lasts, in milliseconds. */
  validityMs: number;
  cspMode: CspMode;
  /** The regional rules chosen for the site, in the order consentedge ships them. */
  rules: readonly RegionRule[];
  /** The deployment's rights sections. */
  rightsSections: readonly RightsSectionSetting[];
  /** The deployment's current values of the variables the rights sections use. */
  rightsVariables: Readonly<Record<string, string>>;
}

/**
 * What the middleware decides with until core has answered once: the protocol's defaults. Twelve
 * months, report-only, every shipped rule, no rights section of the deployment.
 */
export const DEFAULT_SITE: Site = {
  validityMs: consentValidityMs(DEFAULT_CONSENT_VALIDITY),
  cspMode: "report-only",
  rules: REGION_RULES,
  rightsSections: [],
  rightsVariables: {},
};

async function loadSiteSettings(runtime: Runtime): Promise<SiteSettings> {
  const response = await callCore(
    runtime,
    "GET",
    buildPath(ROUTES.siteSettings, { app: runtime.config.app }),
  );
  if (!response.ok) throw new CoreError(response.status);
  return v.parse(SiteSettingsSchema, await response.json());
}

/** The site's settings from the cache; the defaults while core has never answered. */
export async function siteOf(runtime: Runtime): Promise<Site> {
  const settings = await cached(runtime, "settings", () => loadSiteSettings(runtime));
  if (!settings) return DEFAULT_SITE;
  let validityMs = DEFAULT_SITE.validityMs;
  try {
    const parsed = consentValidityMs(settings.validity);
    if (parsed > 0) validityMs = parsed;
  } catch {
    // A duration that cannot be read leaves the default.
  }
  return {
    validityMs,
    cspMode: settings.cspMode,
    rules: chosenRegionRules(settings.regionRules),
    rightsSections: settings.rightsSections,
    rightsVariables: settings.rightsVariables,
  };
}
