/**
 * What the user API answers, as plain data: the shapes the user dashboard reads. Nothing here
 * touches a binding.
 */
import type { Hash, Prompt, PurposeDecision } from "@consentedge/schema";

/** The locale and region a user asked for; both optional. */
export interface Variant {
  locale?: string | undefined;
  region?: string | undefined;
}

/** A section as a user reads it. */
export interface SectionView {
  hash: Hash;
  text: string;
}

/** Why a session may not decide on a purpose; null when it may. */
export type ChoiceRefusal =
  | "not_consent"
  | "missing_authority"
  | "device_subject"
  | "not_the_data_subject"
  | "organisation_required"
  | null;

/** Why a session may not object to a purpose; null when it may. */
export type ObjectionRefusal =
  | "not_objectable"
  | "missing_authority"
  | "device_subject"
  | "not_the_data_subject"
  | "organisation_required"
  | "already_objected"
  | null;

/** One purpose as the user dashboard shows it. */
export interface ChoiceView {
  purpose: string;
  instrument: string;
  class: string;
  owner: string;
  optional: boolean;
  revision: number;
  /** Whether the deployment has the purpose enabled. */
  enabled: boolean;
  /** The entitlement decision for the session's subject. */
  entitled: boolean;
  reason: PurposeDecision["reason"];
  /** Whose condition failed when the purpose is not entitled; null otherwise. */
  party: "subject" | "organisation" | null;
  /** The document the purpose's instrument rests on (`terms` for a contract); null if none. */
  document: string | null;
  /** The subject's grant: its state, the revision it was given for, and when. Null if none. */
  grant: { state: string; revision: number; occurredAt: string } | null;
  /** Whether this session may grant or withdraw, and if not, why. */
  canChange: boolean;
  refusal: ChoiceRefusal;
  /**
   * Whether this session may object to the purpose (`legitimate_interest` and `source_terms`
   * only), and if not, why.
   */
  canObject: boolean;
  objectionRefusal: ObjectionRefusal;
  /** What the purpose does: data items with operations, recipients, retention. */
  data: Record<string, string[]>;
  recipients: string[];
  retention: string | null;
  /** The purpose's published text; null if no version in force contains it. */
  section: SectionView | null;
}

/** The response of `GET /user/api/choices`. */
export interface ChoicesView {
  subject: string;
  org?: string;
  manifest: string | null;
  purposes: ChoiceView[];
  prompts: Prompt[];
  evaluatedAt: string;
}
