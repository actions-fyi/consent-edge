/**
 * The app form as data.
 */
import type { CiTrustRule } from "@consentedge/schema";
import type { AppInput } from "./api.ts";

/** What the app form's fields hold. */
export interface AppDraft {
  id: string;
  jwksUrl: string;
  baseUrl: string;
  ciTrust: { repository: string; ref: string; environment: string }[];
}

/** The body of `PUT /apps/:app` for a draft: an empty base URL means none; so for environments. */
export function appInput(draft: AppDraft): AppInput {
  return {
    jwksUrl: draft.jwksUrl.trim(),
    baseUrl: draft.baseUrl.trim() === "" ? null : draft.baseUrl.trim(),
    ciTrust: draft.ciTrust.map((rule): CiTrustRule => {
      const environment = rule.environment.trim();
      return {
        repository: rule.repository.trim(),
        ref: rule.ref.trim(),
        ...(environment === "" ? {} : { environment }),
      };
    }),
  };
}
