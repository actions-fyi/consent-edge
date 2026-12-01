/**
 * What the admin API answers, as plain data: the shapes the admin dashboard reads. Nothing here
 * touches a binding.
 */
import type {
  ConsentProof,
  PolicyVersion,
  ProofFailure,
  StoredEvent,
  TraceSample,
} from "@consentedge/schema";
import type { ArchiveCheck } from "../archive/types.ts";
import type { LogAnchor } from "../log/chain.ts";
import type { CheckpointCheck } from "../log/checkpoint-types.ts";
import type { Settings } from "../policy/settings-types.ts";
import type {
  DeletionTaskCount,
  DeletionTaskRecord,
  LogVerification,
  StoredComparison,
  WaitingCount,
  WaitingReportRecord,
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
  /** Who is asking, and whether they are the deployment's privacy contact. */
  identity: string;
  isPrivacyContact: boolean;
}

/** A policy version in a list: without its text. */
export interface PolicyVersionSummary {
  version: PolicyVersion;
  /** What the comparison found: the reasons of the tier, rule violations, who is asked again. */
  comparison: StoredComparison;
  approvedBy: string | null;
  inForceAt: string | null;
  rejectedAt: string | null;
  rejectedBy: string | null;
  supersededAt: string | null;
}

/** A policy version with everything a reviewer needs to decide on it. */
export interface PolicyVersionDetail extends PolicyVersionSummary {
  /** The `PRIVACY.md` of the version. */
  content: string;
  /**
   * The version this one is compared with for the diff: the one in force now, or for a version
   * that is or was in force, the one it was compared with when it was created. Null for a first
   * version.
   */
  previous: { number: number; content: string } | null;
  /**
   * The comparison against the version in force now (protocol §5). For a pending version it is
   * what approval checks; it can differ from `comparison`, which was made when the content was
   * first seen. Null for a version that is no longer pending.
   */
  current: StoredComparison | null;
  variables: {
    /** The variables an approval must give a value for, sorted. */
    required: string[];
    /** The values the settings would fill in: the deployment's, overridden by the app's. */
    values: Record<string, string>;
    /** The required variables the settings have no value for. */
    missing: string[];
  };
  /** Whether the administrator asking is the privacy contact of the app. */
  mayDecide: boolean;
}

/** What `GET /admin/api/apps/:app/consents/:id` answers: a stored proof, verified again. */
export interface ProofInspection {
  id: string;
  /** The consent record the proof belongs to; null if the log no longer has it. */
  event: StoredEvent | null;
  proof: ConsentProof;
  /** Whether the proof verifies now, against the record (protocol §7, "Verification"). */
  verification: { ok: true } | { ok: false; failures: (ProofFailure | string)[] };
  receipt: {
    /** Whether the receipt's signature verifies against the signer's current key set. */
    verified: boolean;
    /** Why not, when it does not: a code of the protocol's verification failures. */
    reason?: string;
    /** `gate` for the middleware of the site, `core` for the privacy portal. */
    signer: "gate" | "core";
  };
  /** The interaction, decoded: one entry per sample with its time since the page was shown. */
  trace: TraceSample[];
  /** The pressed button with its text and its boundaries in the page. */
  button: ConsentProof["button"];
  /** Where the click or touch landed, and whether that is within the button. */
  landing: ConsentProof["landing"];
  landingWithinButton: boolean | null;
  /** Proof of read: where the policy ended, how far the page was scrolled, the viewport. */
  read: {
    endReached: boolean;
    policyEnd: number | null;
    maxScrollY: number;
    viewportHeight: number;
  };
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

/** A deletion task in the admin dashboard. */
export interface AdminDeletionTask extends DeletionTaskRecord {
  /** Whether the administrator asking is the privacy contact of the task's app. */
  mayDecide: boolean;
}

/** What `GET /admin/api/deletion-tasks` answers. */
export interface AdminDeletionTasks {
  /** The tasks, oldest first. */
  tasks: AdminDeletionTask[];
  /** The cursor of the next page; null when there is none. */
  next: string | null;
  /** How many tasks there are for the app filter, whatever the other filters say. */
  counts: DeletionTaskCount;
}

/** What `GET /admin/api/waiting` answers (protocol §11, "Waiting records"). */
export interface WaitingStatus {
  /** What core took from its own dead-letter queue and holds for retry. */
  core: WaitingCount;
  /** The latest report of the middleware and of the app of each site. */
  reports: WaitingReportRecord[];
}
