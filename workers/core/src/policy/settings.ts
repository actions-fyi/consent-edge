/**
 * The deployment settings policies are approved and served with: the privacy contact, the
 * template variable values and the rights sections (protocol §4, §6).
 */
import { matchesJurisdiction } from "@consentedge/schema";
import type { RightsSection } from "@consentedge/schema";
import type { AdminCaller } from "../env.ts";
import type { AppRecord, RightsSectionSetting, SettingsStore } from "../store/index.ts";

/** The deployment settings, with defaults for what was never set. */
export interface Settings {
  /** The identity of the privacy contact; null until setup named one. */
  privacyContact: string | null;
  /** Template variable values of the deployment. */
  variables: Record<string, string>;
  rightsSections: RightsSectionSetting[];
}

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
 * The rights hook of `renderPolicy` (protocol §4) from the deployment's rights sections: the
 * first section whose jurisdiction covers the visitor's and whose locale fits the policy's. A
 * section's locale fits when it is the policy's, or its language, or when the section has none.
 */
export function rightsHook(sections: readonly RightsSectionSetting[]): RightsSection {
  return (jurisdiction, locale) => {
    const language = locale.split("-")[0];
    const section = sections.find(
      (entry) =>
        (entry.locale === null || entry.locale === locale || entry.locale === language) &&
        matchesJurisdiction(entry.jurisdiction, jurisdiction),
    );
    return section?.markdown ?? null;
  };
}
