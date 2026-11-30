/**
 * Serving a policy version (protocol §4): the variables filled with the values it was approved
 * with, the conditions decided for the visitor's jurisdiction, the rights section of the
 * jurisdiction, and consentedge's own section at the end.
 */
import {
  chosenRegionRules,
  renderPolicy,
  renderVariables,
  resolveJurisdiction,
  rightsSectionOf,
  rightsVariablesOf,
  withConsentedgeSection,
} from "@consentedge/schema";
import type {
  Jurisdiction,
  RegionRule,
  RenderPartyState,
  RenderResult,
  VisitorLocation,
} from "@consentedge/schema";
import type { AppRecord, PolicyRow, RightsSectionSetting } from "../store/index.ts";
import { policyOf } from "./observe.ts";

/** The regional rules chosen for a site, in the order consentedge ships them (protocol §8). */
export function regionRulesOf(app: Pick<AppRecord, "regionRules">): readonly RegionRule[] {
  return chosenRegionRules(app.regionRules);
}

/** The jurisdiction of a visitor of the app's site, by the site's regional rules. */
export function jurisdictionFor(
  app: Pick<AppRecord, "regionRules">,
  location: VisitorLocation,
): Jurisdiction {
  return resolveJurisdiction(location, regionRulesOf(app));
}

/** What a rendering is for. */
export interface ServeOptions {
  jurisdiction: Jurisdiction;
  /** The party's choices; without it no choice is stated. */
  party?: RenderPartyState | undefined;
  rights: readonly RightsSectionSetting[];
  /**
   * The deployment's current variable values. The rights sections are not part of a version, so
   * the names only they use are filled from here (protocol §4).
   */
  deployment: Readonly<Record<string, string>>;
  /** Values to render with instead of the approved ones: for a preview before approval. */
  variables?: Readonly<Record<string, string>> | undefined;
}

/**
 * Renders a stored version as it is served: `renderPolicy` over the policy with consentedge's
 * own section, with the rights hook of the deployment. A version that was never approved has no
 * values; it renders only with `options.variables`. Variables only the rights sections use are
 * filled from the deployment's current values.
 */
export function servePolicy(row: PolicyRow, options: ServeOptions): RenderResult {
  return renderPolicy(withConsentedgeSection(policyOf(row)), {
    variables: renderVariables(
      options.variables ?? row.version.variables,
      rightsVariablesOf(options.rights, options.deployment).variables,
    ),
    jurisdiction: options.jurisdiction,
    party: options.party,
    rights: rightsSectionOf(options.rights),
  });
}
