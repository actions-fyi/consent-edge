/**
 * Deployment settings as plain data. Nothing here touches a binding, so both the Worker and the
 * dashboards can use the type.
 */

/** The settings as the rest of core reads them. */
export interface Settings {
  /** Identity of the privacy contact; null until setup named one. */
  privacyContact: string | null;
  /** Locales policy versions are created for. */
  locales: string[];
  /** Regions policy versions are created for. */
  regions: string[];
  /** Values of template variables, e.g. `controller.name`. */
  variables: Record<string, string>;
}
