/**
 * Deployment settings with their defaults (glossary: Deployment, Privacy contact).
 */
import type { DeploymentSettings, SettingsStore } from "../store/index.ts";
import type { Settings } from "./types.ts";

export type { Settings } from "./types.ts";

/** What a deployment starts with: one locale, one region, no variables. */
export const DEFAULT_SETTINGS = {
  locales: ["en"],
  regions: ["EU"],
  variables: {},
} as const satisfies Omit<DeploymentSettings, "privacy_contact" | "plugin_config">;

/** Reads the deployment settings. */
export async function loadSettings(store: SettingsStore): Promise<Settings> {
  const [privacyContact, locales, regions, variables] = await Promise.all([
    store.getSetting("privacy_contact"),
    store.getSetting("locales"),
    store.getSetting("regions"),
    store.getSetting("variables"),
  ]);
  return {
    privacyContact,
    locales: locales ?? [...DEFAULT_SETTINGS.locales],
    regions: regions ?? [...DEFAULT_SETTINGS.regions],
    variables: variables ?? {},
  };
}

/** How a privacy contact that is a token subject, not an email address, is written. */
export const SUBJECT_PREFIX = "sub:";

/**
 * True when the administrator is the deployment's privacy contact. Like is compared with like:
 * a contact written as an email address matches an identity from a verified `email` claim,
 * without regard to case; a contact written `sub:<subject>` matches an identity from the `sub`
 * claim exactly. So nobody becomes the privacy contact by choosing a subject that reads like the
 * contact's address.
 */
export function isPrivacyContact(
  settings: Settings,
  admin: { identity: string; kind: "email" | "sub" },
): boolean {
  const contact = settings.privacyContact;
  if (contact === null) return false;
  if (contact.startsWith(SUBJECT_PREFIX)) {
    return admin.kind === "sub" && contact.slice(SUBJECT_PREFIX.length) === admin.identity;
  }
  return admin.kind === "email" && contact.toLowerCase() === admin.identity.toLowerCase();
}
