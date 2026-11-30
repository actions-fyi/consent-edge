/**
 * The site form as data.
 */
import { CSP_MODES, DEFAULT_CONSENT_VALIDITY } from "@consentedge/schema";
import type { CspMode } from "@consentedge/schema";
import type { AppInput, AppRecord } from "./api.ts";
import { variableRows, variablesOf, type VariableRow } from "./setup-form.ts";

/** What the site form's fields hold. */
export interface AppDraft {
  id: string;
  jwksUrl: string;
  baseUrl: string;
  /** The origin of the site the middleware stands on. Empty: no middleware. */
  gateOrigin: string;
  /** An ISO 8601 duration such as `P1Y`. */
  validity: string;
  cspMode: CspMode;
  /** True: every regional rule consentedge ships. False: the ones in `regionRules`. */
  allRules: boolean;
  regionRules: string[];
  variables: VariableRow[];
  /** The contact of this app. Empty: the deployment's. */
  privacyContact: string;
}

/** The form of a site that is not registered yet. */
export function emptyAppDraft(): AppDraft {
  return {
    id: "",
    jwksUrl: "",
    baseUrl: "",
    gateOrigin: "",
    validity: DEFAULT_CONSENT_VALIDITY,
    cspMode: CSP_MODES[0],
    allRules: true,
    regionRules: [],
    variables: [],
    privacyContact: "",
  };
}

/** The form of a registered site. */
export function appDraft(app: AppRecord): AppDraft {
  return {
    id: app.id,
    jwksUrl: app.jwksUrl,
    baseUrl: app.baseUrl ?? "",
    gateOrigin: app.gateOrigin ?? "",
    validity: app.validity,
    cspMode: app.cspMode,
    allRules: app.regionRules === null,
    regionRules: [...(app.regionRules ?? [])],
    variables: variableRows(app.variables),
    privacyContact: app.privacyContact ?? "",
  };
}

const orNull = (text: string): string | null => (text.trim() === "" ? null : text.trim());

/**
 * The body of `PUT /apps/:app` for a draft. The request replaces the whole record, so every
 * member is sent. Empty fields mean none; an empty validity means the default.
 */
export function appInput(draft: AppDraft): AppInput {
  return {
    jwksUrl: draft.jwksUrl.trim(),
    baseUrl: orNull(draft.baseUrl),
    gateOrigin: orNull(draft.gateOrigin),
    validity: draft.validity.trim() === "" ? DEFAULT_CONSENT_VALIDITY : draft.validity.trim(),
    cspMode: draft.cspMode,
    regionRules: draft.allRules ? null : draft.regionRules.toSorted(),
    variables: variablesOf(draft.variables),
    privacyContact: orNull(draft.privacyContact),
  };
}

/**
 * True when a named privacy contact is the signed-in identity: an email address compared without
 * case, or `sub:<subject>`. Only a hint for the form; core decides.
 */
export function isContactIdentity(contact: string, identity: string): boolean {
  if (contact.startsWith("sub:")) return contact.slice(4) === identity;
  return contact.trim().toLowerCase() === identity.toLowerCase();
}
