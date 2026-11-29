/**
 * What the admin API answers, as plain data: the shapes the admin dashboard reads. Nothing here
 * touches a binding.
 */
import type { CheckpointCheck } from "../log/checkpoint-types.ts";
import type { Hash, TierReason } from "@consentedge/schema";
import type { ArchiveCheck } from "../archive/types.ts";
import type { LogAnchor } from "../log/chain.ts";
import type { Settings } from "../policy/types.ts";
import type {
  LogVerification,
  PlacementRecord,
  PolicyVersionRow,
  SectionRecord,
} from "../store/types.ts";

/** One line of the setup status. */
export interface SetupCheck {
  id: "privacy_contact" | "core_origin" | "apps";
  ok: boolean;
  /** Whether setup is incomplete without it. Only the privacy contact is required. */
  required: boolean;
  detail: string;
}

/** What the dashboard shows its banner from. */
export interface SetupStatus {
  /** True when everything required is set. The banner clears. */
  complete: boolean;
  /** IDs of the required checks that fail. */
  missing: string[];
  checks: SetupCheck[];
  settings: Settings;
  /** Who is asking, and whether they are the privacy contact. */
  identity: string;
  isPrivacyContact: boolean;
}

/** A purpose of a published manifest with the deployment's setting. */
export interface PurposeView {
  app: string;
  purpose: string;
  instrument: string;
  class: string;
  owner: string;
  optional: boolean;
  revision: number;
  enabled: boolean;
  /** When the setting was last changed; null if the purpose has none. */
  updatedAt: string | null;
}

/** A placement with its text and the template variables the text uses. */
export interface PlacementView extends PlacementRecord {
  text: string;
  variables: string[];
}

/** A section as a policy version lists it. */
export type VersionSection = Pick<SectionRecord, "hash" | "text" | "owner" | "source">;

/** The version a policy version replaces, with its texts: what a reviewer compares against. */
export interface PreviousVersion {
  id: Hash;
  effectiveAt: string;
  publishedAt: string | null;
  sections: VersionSection[];
}

/** A policy version with the texts it lists. */
export interface PolicyVersionDetail extends PolicyVersionRow {
  /** The section texts in document order. */
  sections: VersionSection[];
  /** The manifest the version was created from: commit and tiers of the submission. */
  manifestInfo: { commit: string; tier: string | null; minimumTier: string | null } | null;
  /**
   * The published version of the same document, locale and region that this one replaces: for a
   * version that is not published yet, the newest published one; for a published version, the
   * one before it. Null for a document's first version.
   */
  previous: PreviousVersion | null;
  /**
   * Why the change has its tier (protocol §4): the declarations of this version's manifest
   * compared with those of the manifest behind `previous`, or with nothing for a first version.
   * Empty when both versions come from the same manifest (only deployer sections changed).
   */
  reasons: TierReason[];
}

/** The response of `GET /admin/api/log/verify`. */
export interface LogStatus {
  /** A stretch of the hash chain, verified. */
  verification: LogVerification;
  /** The last entry of the log. */
  head: LogAnchor;
  /** The archive checked against the log. */
  archive: ArchiveCheck;
  /** The log compared with the head core last signed and kept outside the database. */
  checkpoint: CheckpointCheck;
}
