/**
 * The shape of the deployment settings, as plain data. It is a module of its own so that the
 * dashboards can import the type without the store and its bindings.
 */
import type { RightsSectionSetting } from "../store/types.ts";

/** The deployment settings, with defaults for what was never set. */
export interface Settings {
  /** The identity of the privacy contact; null until setup named one. */
  privacyContact: string | null;
  /** Template variable values of the deployment. */
  variables: Record<string, string>;
  rightsSections: RightsSectionSetting[];
}
