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

/** True when `identity` is the deployment's privacy contact. Identities compare without case. */
export function isPrivacyContact(settings: Settings, identity: string): boolean {
  return (
    settings.privacyContact !== null &&
    settings.privacyContact.toLowerCase() === identity.toLowerCase()
  );
}
