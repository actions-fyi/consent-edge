/**
 * The records the store hands out and takes in. Plain data: nothing here depends on the database
 * library, so the rest of core, and any other storage adapter, can use these types.
 */
import type { RightsSectionSetting } from "@consentedge/schema";
import type {
  AddedCategory,
  ChangeError,
  ChangeNote,
  ChangeReason,
  ConsentProof,
  CspMode,
  CspViolation,
  DeclarationChange,
  DeclarationSnapshot,
  DeletionTaskStatus,
  DriftReport,
  Finding,
  Hash,
  PolicySource,
  PolicyVersion,
  PolicyVersionState,
  RequestKind,
  RequestStatus,
  StoredDeletionTask,
  StoredEvent,
  SubjectDigest,
  Tier,
  Timestamp,
  WaitingSource,
} from "@consentedge/schema";
import type { LogAnchor, LogFault } from "../log/chain.ts";

/** An app covered by the deployment (architecture: `apps`). */
export interface AppRecord {
  /** The app slug. */
  id: string;
  /** Where the app publishes its keys (protocol §10). */
  jwksUrl: string;
  /** Base URL of the endpoints the app implements (protocol §11). */
  baseUrl: string | null;
  /**
   * The origin of the site the middleware stands on (protocol §12). The middleware's keys are
   * read from it, and it is the issuer of consent receipts. Null: no middleware may call core.
   */
  gateOrigin: string | null;
  /** How long a consent lasts on the site: an ISO 8601 duration (protocol §7, "Validity"). */
  validity: string;
  /** How long before the expiry the party is asked again: an ISO 8601 duration (protocol §7). */
  askAgainLead: string;
  /** The mode of the site's Content-Security-Policy (protocol §12). */
  cspMode: CspMode;
  /** IDs of the regional rules chosen for the site; null means all rules consentedge ships. */
  regionRules: string[] | null;
  /** Template variable values of this app; they override the deployment's (protocol §4). */
  variables: Record<string, string>;
  /** The privacy contact of this app; null means the deployment's. */
  privacyContact: string | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** What {@link Store.putApp} takes. Members left out get their defaults. */
export interface AppInput {
  id: string;
  jwksUrl: string;
  baseUrl?: string | null;
  gateOrigin?: string | null;
  validity?: string;
  askAgainLead?: string;
  cspMode?: CspMode;
  regionRules?: string[] | null;
  variables?: Record<string, string>;
  privacyContact?: string | null;
}

/** What core keeps of the comparison that gave a policy version its tier (protocol §5). */
export interface StoredComparison {
  reasons: ChangeReason[];
  errors: ChangeError[];
  /** What the comparison points out without forbidding it, such as a revision raised by itself. */
  notes: ChangeNote[];
  askAgain: string[];
  declarations: DeclarationChange[];
  text: "unchanged" | "editorial";
}

/** A policy version with its text and what core keeps beside it (protocol §6). */
export interface PolicyRow {
  version: PolicyVersion;
  /** The `PRIVACY.md` as it was observed or authored. */
  content: string;
  comparison: StoredComparison;
  approvedBy: string | null;
  /** When the version came into force; kept after it was superseded. */
  inForceAt: Timestamp | null;
  rejectedAt: Timestamp | null;
  rejectedBy: string | null;
  supersededAt: Timestamp | null;
  /** When the `policy.in_force` webhook was enqueued; null until then. */
  announcedAt: Timestamp | null;
}

/** What {@link Store.createPolicy} takes: a new, pending version. */
export interface PolicyCreate {
  app: string;
  number: number;
  source: PolicySource;
  locale: string;
  root: Hash;
  content: string;
  categories: AddedCategory[];
  declarations: DeclarationSnapshot[];
  ownSection: number;
  tier: Tier;
  comparedWith: number | null;
  comparison: StoredComparison;
  createdAt: Timestamp;
}

/** Filter of {@link Store.findPolicies}, across apps. */
export interface PolicySearch {
  app?: string;
  state?: PolicyVersionState;
  /** Versions whose effective date is not after this moment. */
  effectiveUntil?: Timestamp;
  /** Only versions in force whose `policy.in_force` webhook was not enqueued yet. */
  unannounced?: boolean;
}

/** A stored proof of consent (protocol §7). */
export interface ProofRecord {
  app: string;
  /** The ID of the consent record. */
  event: Hash;
  subject: string;
  proof: ConsentProof;
  receipt: string;
  createdAt: Timestamp;
}

/** A finding as core keeps it: seen `count` times between `firstSeenAt` and `lastSeenAt`. */
export interface FindingRecord extends Omit<Finding, "seenAt"> {
  key: string;
  app: string;
  firstSeenAt: Timestamp;
  lastSeenAt: Timestamp;
}

/** A drift report as core keeps it. */
export interface DriftRecord extends Omit<DriftReport, "seenAt"> {
  key: string;
  app: string;
  firstSeenAt: Timestamp;
  lastSeenAt: Timestamp;
}

/** A Content-Security-Policy violation as core keeps it. */
export interface CspViolationRecord extends CspViolation {
  key: string;
  app: string;
  count: number;
  firstSeenAt: Timestamp;
  lastSeenAt: Timestamp;
}

/**
 * One row a report endpoint adds or counts up. `key` is the row's identity; the two times are
 * when it was first and last seen within the report.
 */
export type Seen<T> = T & {
  key: string;
  count: number;
  firstSeenAt: Timestamp;
  seenAt: Timestamp;
};

/** Filter of the report listings. */
export interface ReportFilter {
  app?: string;
  /** Findings only: the kind and the decision. */
  kind?: string;
  decision?: string;
  /** Findings only: where it was seen, e.g. `csp` for what browsers reported. */
  source?: string;
  /** Most rows to return, newest first. Default 200, at most 1000. */
  limit?: number;
}

/** A data-subject request (protocol §11; architecture: `requests`). */
export interface RequestRecord {
  id: string;
  app: string;
  subject: string;
  kind: RequestKind;
  /** For an erasure of the data of one declaration only. */
  declaration: string | null;
  status: RequestStatus;
  deadline: Timestamp;
  appRequestId: string | null;
  event: Hash | null;
  completionEvent: Hash | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  completedAt: Timestamp | null;
  /** The status the app last reported; null until it reported one. */
  reportedStatus: RequestStatus | null;
  /** For an erasure: the number of deletion tasks the app says it made; null until it said so. */
  expectedTasks: number | null;
}

/** What {@link Store.createRequest} takes. */
export type RequestInput = Pick<
  RequestRecord,
  "id" | "app" | "subject" | "kind" | "declaration" | "deadline" | "event" | "createdAt"
>;

/** The fields {@link Store.updateRequest} may change. */
export type RequestPatch = Partial<
  Pick<
    RequestRecord,
    | "status"
    | "appRequestId"
    | "completionEvent"
    | "completedAt"
    | "reportedStatus"
    | "expectedTasks"
  >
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

/** A deletion task as core keeps it, with who marked it done (protocol §7). */
export interface DeletionTaskRecord extends StoredDeletionTask {
  /** When core stored it. */
  receivedAt: Timestamp;
  /** Identity of who marked it done, as the admin sign-in asserted it; null while it is open. */
  doneBy: string | null;
}

/** Filter and paging of {@link Store.listDeletionTasks}. */
export interface DeletionTaskFilter {
  app?: string;
  status?: DeletionTaskStatus;
  subject?: string;
  /** Only the tasks of this erasure request. */
  request?: string;
  /** Return the tasks after this one in the order of the listing: `createdAt`, then `id`. */
  after?: { createdAt: Timestamp; id: string };
  /** Most tasks to return. Default 500. */
  limit?: number;
}

/** How many deletion tasks there are, and how many of them are open. */
export interface DeletionTaskCount {
  total: number;
  open: number;
  /** When the oldest open task was made; null when none is open. */
  oldestOpen: Timestamp | null;
}

/** A queue message core could not deliver and keeps for retry (protocol §11, "Waiting records"). */
export interface WaitingMessage {
  /** The ID of the queue message. */
  id: string;
  kind: string;
  app: string | null;
  /** The message as it travelled on the queue. */
  body: unknown;
  /** Since when it waits. */
  since: Timestamp;
  /** How often the scheduled run tried it. */
  attempts: number;
  nextTryAt: Timestamp;
}

/** How many records wait, and since when the oldest of them does. */
export interface WaitingCount {
  waiting: number;
  since: Timestamp | null;
}

/** The latest waiting report of a middleware or an app (protocol §11, "Waiting records"). */
export interface WaitingReportRecord extends WaitingCount {
  app: string;
  source: WaitingSource;
  /** When the Worker counted. */
  reportedAt: Timestamp;
  /** When core took the report. */
  receivedAt: Timestamp;
}

export type { RightsSectionSetting };

/** Deployment settings and their value types. */
export interface DeploymentSettings {
  /** Identity of the privacy contact, as the admin sign-in asserts it (glossary: Privacy contact). */
  privacy_contact: string;
  /** Values of the template variables, e.g. `contact.name` (protocol §4). */
  variables: Record<string, string>;
  /** The rights sections; the first that fits a visitor is rendered (protocol §4). */
  rights_sections: RightsSectionSetting[];
  /** Configuration of plugins, by plugin ID, as each plugin's schema parsed it. */
  plugin_config: Record<string, unknown>;
}

/** Filter and paging of {@link Store.searchEvents}. */
export interface EventSearch {
  app?: string;
  subject?: string;
  /** Events that name this declaration: offered, withdrawn, carried, or erased. */
  declaration?: string;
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

/** One bucket as `GET /v1/sync/buckets/{n}` answers it (protocol §9). */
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
