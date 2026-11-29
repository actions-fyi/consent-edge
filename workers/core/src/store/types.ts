/**
 * The records the store hands out and takes in. Plain data: nothing here depends on the database
 * library, so the rest of core, and any other storage adapter, can use these types.
 */
import type {
  CiTrustRule,
  Hash,
  Manifest,
  PolicyVersion,
  PolicyVersionState,
  RequestKind,
  RequestStatus,
  StoredEvent,
  SubjectDigest,
  Tier,
  Timestamp,
} from "@consentedge/schema";
import type { LogAnchor, LogFault } from "../log/chain.ts";

/** An app covered by the deployment (architecture: `apps`). */
export interface AppRecord {
  /** The app slug. */
  id: string;
  /** Where the app publishes its keys (protocol §9). */
  jwksUrl: string;
  /** Base URL of the endpoints the app implements (protocol §10). */
  baseUrl: string | null;
  /** Who may submit manifests for the app from CI (protocol §9). */
  ciTrust: CiTrustRule[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** What {@link Store.putApp} takes. */
export interface AppInput {
  id: string;
  jwksUrl: string;
  baseUrl?: string | null;
  ciTrust?: CiTrustRule[];
}

/** A stored manifest (architecture: `manifests`). */
export interface ManifestRecord {
  hash: Hash;
  app: string;
  manifest: Manifest;
  /** Declared and computed minimum tier of the submission (protocol §4); null if not recorded. */
  tier: Tier | null;
  minimumTier: Tier | null;
  submittedAt: Timestamp;
  /** When the manifest came into force; null while it is not published. */
  publishedAt: Timestamp | null;
}

/** What {@link Store.saveManifest} takes. */
export interface ManifestSave {
  hash: Hash;
  manifest: Manifest;
  tier?: Tier;
  minimumTier?: Tier;
  submittedAt: Timestamp;
}

/** Who a section belongs to (architecture: `sections`). */
export const SECTION_OWNERS = ["app", "catalogue", "deployer"] as const;
/** One of {@link SECTION_OWNERS}. */
export type SectionOwner = (typeof SECTION_OWNERS)[number];

/** A section's text by hash. */
export interface SectionRecord {
  hash: Hash;
  text: string;
  owner: SectionOwner;
  /** The app, when the owner is an app. */
  app: string | null;
  /** For a rendered section: the hash of the text before its variables were resolved. */
  source: Hash | null;
  createdAt: Timestamp;
}

/** What {@link Store.putSections} takes. */
export type SectionInput = Omit<SectionRecord, "source"> & { source?: Hash | null };

/** Where a placed section goes relative to the app's own sections. */
export const PLACEMENT_POSITIONS = ["before", "after"] as const;
/** One of {@link PLACEMENT_POSITIONS}. */
export type PlacementPosition = (typeof PLACEMENT_POSITIONS)[number];

/** A deployer or catalogue section placed into a document (glossary: Section). */
export interface PlacementRecord {
  id: string;
  owner: Exclude<SectionOwner, "app">;
  /** The app the placement is for; null for every app. */
  app: string | null;
  document: string;
  /** Null matches every locale. */
  locale: string | null;
  /** Null matches every region. */
  regions: string[] | null;
  position: PlacementPosition;
  /** Order among the placements of one position; ties are broken by ID. */
  sort: number;
  /** Hash of the section text as written, before variables are resolved. */
  hash: Hash;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** A policy version with its lifecycle (protocol §5; architecture: `policy_versions`). */
export interface PolicyVersionRow {
  id: Hash;
  app: string;
  version: PolicyVersion;
  state: PolicyVersionState;
  /** Tier of the change that created the version (protocol §4). */
  tier: Tier;
  /** The document revision the version carries, kept outside its hashed content. */
  revision: number;
  createdAt: Timestamp;
  approvedAt: Timestamp | null;
  approvedBy: string | null;
  publishedAt: Timestamp | null;
  rejectedAt: Timestamp | null;
  /** Who rejected the version, or `superseded`. Absent means null. */
  rejectedBy?: string | null;
  /** When the `policy.published` webhook was enqueued; null or absent until then. */
  announcedAt?: Timestamp | null;
}

/** Filter of {@link Store.listPolicyVersions}. */
export interface PolicyVersionFilter {
  state?: PolicyVersionState;
  document?: string;
}

/** Filter of {@link Store.findPolicyVersions}, across apps. */
export interface PolicyVersionSearch extends PolicyVersionFilter {
  app?: string;
  /** Versions created from this manifest. */
  manifest?: Hash;
  /** Versions whose effective date is not after this moment. */
  effectiveUntil?: Timestamp;
  /** Only published versions whose `policy.published` webhook was not enqueued yet. */
  unannounced?: boolean;
}

/** What {@link Store.publishBatch} writes, in one transaction. */
export interface BatchPublication {
  app: string;
  /** The approved versions that become `published`, each with its document revision. */
  versions: readonly { id: Hash; revision: number }[];
  publishedAt: Timestamp;
  /** The manifest that comes into force with them; absent when it already is. */
  manifest?: { hash: Hash; at: Timestamp };
  /** Settings for purposes that have none yet; existing settings are left as they are. */
  purposeSettings: readonly { purpose: string; enabled: boolean }[];
}

/** The lifecycle fields a transition sets (protocol §5). */
export interface PolicyVersionTransition {
  state: PolicyVersionState;
  revision?: number;
  approvedAt?: Timestamp;
  approvedBy?: string;
  publishedAt?: Timestamp;
  rejectedAt?: Timestamp;
  rejectedBy?: string;
}

/** A purpose's deployment setting. */
export interface PurposeSetting {
  purpose: string;
  enabled: boolean;
  updatedAt: Timestamp;
}

/** A stored grant (glossary: Grant). `state` is the type of the deciding event. */
export interface GrantRecord {
  subject: string;
  purpose: string;
  state: "granted" | "withdrawn" | "objected";
  /** The revision the deciding event names; compare with the purpose's current revision. */
  revision: number;
  event: Hash;
  occurredAt: Timestamp;
}

/** A data-subject request (protocol §10; architecture: `requests`). */
export interface RequestRecord {
  id: string;
  app: string;
  subject: string;
  kind: RequestKind;
  purpose: string | null;
  status: RequestStatus;
  deadline: Timestamp;
  appRequestId: string | null;
  event: Hash | null;
  completionEvent: Hash | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  completedAt: Timestamp | null;
}

/** What {@link Store.createRequest} takes. */
export type RequestInput = Pick<
  RequestRecord,
  "id" | "app" | "subject" | "kind" | "purpose" | "deadline" | "event" | "createdAt"
>;

/** The fields {@link Store.updateRequest} may change. */
export type RequestPatch = Partial<
  Pick<RequestRecord, "status" | "appRequestId" | "completionEvent" | "completedAt">
> & { updatedAt: Timestamp };

/** Filter of {@link Store.listRequests}. */
export interface RequestFilter {
  app?: string;
  subject?: string;
  status?: RequestStatus;
  /** Only requests that are not completed. */
  open?: boolean;
  /** Only requests that are not completed and whose deadline is before this moment. */
  overdueAt?: Timestamp;
  /** Most rows to return. Default 100. */
  limit?: number;
}

/** Deployment settings and their value types. */
export interface DeploymentSettings {
  /** Identity of the privacy contact, as the admin sign-in asserts it (glossary: Privacy contact). */
  privacy_contact: string;
  /** Locales policy versions are created for. Default `["en"]`. */
  locales: string[];
  /** Regions policy versions are created for. Default `["EU"]`. */
  regions: string[];
  /** Values of the template variables in sections, e.g. `controller.name` (protocol §3). */
  variables: Record<string, string>;
  /** Configuration of plugins, by plugin ID, as each plugin's schema parsed it. */
  plugin_config: Record<string, unknown>;
}

/** Filter and paging of {@link Store.searchEvents}. */
export interface EventSearch {
  app?: string;
  subject?: string;
  purpose?: string;
  type?: string;
  /** `occurredAt` not before / before this moment. */
  from?: Timestamp;
  to?: Timestamp;
  /** Return entries after this log position. Default 0. */
  after?: number;
  /** Most entries to return. Default 100, at most 500. */
  limit?: number;
}

/** One stored event with where it sits in the log. */
export interface EventEntry {
  seq: number;
  app: string;
  receivedAt: Timestamp;
  event: StoredEvent;
}

/** A page of {@link Store.searchEvents}. */
export interface EventPage {
  entries: EventEntry[];
  /** Pass as `after` for the next page; null when there is none. */
  next: number | null;
}

/** A stretch of the log in the archive bucket. */
export interface ArchiveSegment {
  fromSeq: number;
  toSeq: number;
  prevHash: Hash;
  headHash: Hash;
  objectKey: string;
  objectHash: Hash;
  archivedAt: Timestamp;
}

/** Options of {@link Store.appendEvents}. */
export interface AppendOptions {
  /** When core received the batch; recorded with each entry. */
  receivedAt: Timestamp;
  /** Skew window for grant state (protocol §6), in milliseconds. */
  skewWindowMs: number;
}

/** Result of {@link Store.appendEvents}. */
export interface AppendResult {
  /** Outcome per submitted event, in order. */
  outcomes: ("stored" | "duplicate")[];
  /** The log's last entry after the append. */
  head: LogAnchor;
  /** How often the write was planned; more than 1 means another writer got in between. */
  attempts: number;
}

/** One bucket as `GET /v1/sync/buckets/{n}` answers it (protocol §7). */
export interface BucketContent {
  digest: Hash;
  /** Sorted by subject. */
  subjects: SubjectDigest[];
}

/** Options of {@link Store.verifyLog}. */
export interface VerifyLogOptions {
  /** Verify the entries after this position. Default 0: from the start. */
  after?: number;
  /** Most entries to check in this call. Default 1000. */
  limit?: number;
}

/** Result of {@link Store.verifyLog}. */
export type LogVerification =
  | {
      ok: true;
      /** Entries checked in this call. */
      checked: number;
      /** The last entry checked; pass its `seq` as `after` to continue. */
      head: LogAnchor;
      /** True when the end of the log was reached. */
      complete: boolean;
    }
  | { ok: false; checked: number; seq: number; fault: LogFault };

/**
 * Thrown by {@link Store.appendEvents} when other writers kept getting in between for every
 * attempt. Nothing was written; the caller may try again (appends are idempotent).
 */
export class StoreBusyError extends Error {
  override readonly name = "StoreBusyError";
  constructor() {
    super("The log is busy; nothing was written");
  }
}
