/**
 * The deployment settings policies are approved and served with: the privacy contact, the
 * template variable values and the rights sections (protocol §4, §6).
 */
import { rightsVariablesOf } from "@consentedge/schema";
import type { SiteSettings } from "@consentedge/schema";
import type { AdminCaller } from "../env.ts";
import type { AppRecord, SettingsStore } from "../store/index.ts";
import type { Settings } from "./settings-types.ts";

export type { Settings } from "./settings-types.ts";

/** Reads the deployment settings. */
export async function loadSettings(store: SettingsStore): Promise<Settings> {
  const [privacyContact, variables, rightsSections] = await Promise.all([
    store.getSetting("privacy_contact"),
    store.getSetting("variables"),
    store.getSetting("rights_sections"),
  ]);
  return { privacyContact, variables: variables ?? {}, rightsSections: rightsSections ?? [] };
}

/** The privacy contact of an app: its own, or the deployment's. Null when neither is named. */
export function privacyContactOf(
  settings: Pick<Settings, "privacyContact">,
  app?: Pick<AppRecord, "privacyContact"> | null,
): string | null {
  return app?.privacyContact ?? settings.privacyContact;
}

/**
 * True when the administrator is the named privacy contact. A contact is an email address,
 * compared without case, or `sub:<subject>` for an identity provider that sends no verified
 * email. An identity of one kind is never taken for the other.
 */
export function isContact(contact: string | null, admin: AdminCaller): boolean {
  if (contact === null) return false;
  if (contact.startsWith("sub:")) {
    return admin.kind === "sub" && admin.identity === contact.slice(4);
  }
  return admin.kind === "email" && admin.identity === contact.trim().toLowerCase();
}

/**
 * True when two contacts name the same identity, as {@link isContact} compares them: an email
 * address without case, a `sub:` subject exactly. A subject that differs only in case is another
 * identity, so it is not "the same contact written differently".
 */
export function sameContact(a: string, b: string): boolean {
  const [left, right] = [a.trim(), b.trim()];
  if (left.startsWith("sub:") || right.startsWith("sub:")) return left === right;
  return left.toLowerCase() === right.toLowerCase();
}

/** How the contact names an administrator: the form {@link isContact} compares with. */
export function contactOf(admin: AdminCaller): string {
  return admin.kind === "sub" ? `sub:${admin.identity}` : admin.identity;
}

/**
 * The variable values a version of the app is approved with unless the request names others:
 * the deployment's, overridden by the app's (protocol §4).
 */
export function variablesFor(
  settings: Pick<Settings, "variables">,
  app: Pick<AppRecord, "variables">,
): Record<string, string> {
  return { ...settings.variables, ...app.variables };
}

/**
 * The settings of an app's site as the middleware reads them (protocol §11, "Site settings"):
 * what the site form of the admin dashboard holds, and the deployment's rights sections.
 */
export function siteSettingsOf(
  settings: Pick<Settings, "rightsSections" | "variables">,
  app: Pick<AppRecord, "validity" | "askAgainLead" | "cspMode" | "regionRules">,
): SiteSettings {
  return {
    validity: app.validity,
    askAgainLead: app.askAgainLead,
    cspMode: app.cspMode,
    regionRules: app.regionRules,
    rightsSections: settings.rightsSections,
    rightsVariables: rightsVariablesOf(settings.rightsSections, settings.variables).variables,
  };
}
