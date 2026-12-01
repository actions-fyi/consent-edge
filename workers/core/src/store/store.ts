/**
 * The store interface: everything core knows about its database. The rest of core depends on this
 * interface only, so it is also the seam for another storage adapter (architecture, "Plugins":
 * "Storage adapter: implements the store interface").
 */
import type { Hash, StoredEvent } from "@consentedge/schema";
import type { LogAnchor } from "../log/chain.ts";
import type { LogEntry } from "../log/chain.ts";
import type {
  AppendOptions,
  AppendResult,
  AppInput,
  AppRecord,
  ArchiveSegment,
  BucketContent,
  CspViolationRecord,
  DeletionTaskCount,
  DeletionTaskFilter,
  DeletionTaskRecord,
  DeploymentSettings,
  DriftRecord,
  EventPage,
  EventSearch,
  FindingRecord,
  LogVerification,
  PolicyCreate,
  PolicyRow,
  PolicySearch,
  ProofRecord,
  ReportFilter,
  RequestFilter,
  RequestInput,
  RequestPatch,
  RequestRecord,
  Seen,
  VerifyLogOptions,
  WaitingCount,
  WaitingMessage,
  WaitingReportRecord,
} from "./types.ts";
import type {
  CspViolation,
  DeletionTask,
  DriftReport,
  Finding,
  VariableValues,
} from "@consentedge/schema";

/** Apps (architecture: `apps`). */
export interface AppStore {
  /** The app with this slug, or null. */
  getApp(id: string): Promise<AppRecord | null>;
  /** All apps, sorted by slug. */
  listApps(): Promise<AppRecord[]>;
  /** Creates the app or replaces its configuration. */
  putApp(app: AppInput, now: string): Promise<AppRecord>;
  /** Removes the app's registration. Its records stay. False if there was no such app. */
  deleteApp(id: string): Promise<boolean>;
  /**
   * True when the store holds anything recorded under the app's slug: events, requests, or a
   * policy version. Whoever registers the slug next would read it.
   */
  appHasRecords(id: string): Promise<boolean>;
}

/** Policy versions (protocol §6). No version is ever deleted, and no content ever changes. */
export interface PolicyStore {
  /**
   * Stores a new, pending version under the number the caller computed, and supersedes the
   * app's earlier pending versions, in one transaction. False if the number is already taken:
   * another request created a version in between, and the caller reads the latest again.
   */
  createPolicy(input: PolicyCreate): Promise<boolean>;
  /** The app's version with this number, or null. */
  getPolicy(app: string, number: number): Promise<PolicyRow | null>;
  /** The app's version with the highest number, whatever its state, or null. */
  latestPolicy(app: string): Promise<PolicyRow | null>;
  /** The app's version in force, or null. */
  policyInForce(app: string): Promise<PolicyRow | null>;
  /** The app's versions, newest first. */
  listPolicies(app: string): Promise<PolicyRow[]>;
  /** Versions across apps, sorted by effective date, app and number. */
  findPolicies(search?: PolicySearch): Promise<PolicyRow[]>;
  /**
   * Approves a pending version (compare and set): records the variable values, who approved it,
   * when, and from when it is in force. False if it was not pending.
   */
  approvePolicy(
    app: string,
    number: number,
    approval: {
      variables: VariableValues;
      approvedBy: string;
      approvedAt: string;
      effectiveAt: string;
    },
  ): Promise<boolean>;
  /**
   * Rejects a pending version, or an approved one that is not in force yet (compare and set).
   * False if it was in neither state.
   */
  rejectPolicy(app: string, number: number, by: string, at: string): Promise<boolean>;
  /**
   * Brings an approved version into force, in one transaction: it becomes `in_force` (only if it
   * is still `approved`), and every other version of the app that is in force, or that is
   * pending or approved with a lower number, becomes `superseded`. False if it was not approved.
   */
  enforcePolicy(app: string, number: number, at: string): Promise<boolean>;
  /** Supersedes a pending or approved version (compare and set). False if it was neither. */
  supersedePolicy(app: string, number: number, at: string): Promise<boolean>;
  /**
   * Records that the `policy.in_force` webhook of a version was enqueued, only if it was not
   * before (compare and set). False if it already was.
   */
  markAnnounced(app: string, number: number, at: string): Promise<boolean>;
  /** Takes the announcement mark back, after enqueuing the webhook failed. */
  clearAnnounced(app: string, number: number): Promise<void>;
}

/** Proofs of consent, kept beside the consent records (protocol §7). */
export interface ProofStore {
  /** Stores a proof by the ID of its consent record. A proof already stored is left as it is. */
  putProof(proof: ProofRecord): Promise<void>;
  /** The proof of a consent record of the app, or null. */
  getProof(app: string, event: string): Promise<ProofRecord | null>;
  /** Which of the given consent records of the app have a proof stored. */
  proofsOf(app: string, events: readonly string[]): Promise<Set<string>>;
  /** Removes every proof of a subject of the app (erasure). Returns how many. */
  deleteProofs(app: string, subject: string): Promise<number>;
}

/** What the middleware reports: findings, drift, Content-Security-Policy violations (§12). */
export interface ReportStore {
  /**
   * Adds findings, or counts up the ones already known by their key. A finding that is new is
   * stored only while the app has fewer than `cap` findings of its source: beyond that, reports
   * count up what is known and add nothing.
   */
  recordFindings(
    app: string,
    findings: readonly Seen<Omit<Finding, "count" | "seenAt">>[],
    cap: number,
  ): Promise<void>;
  /** Adds drift reports, or counts up the ones already known; at most `cap` rows per app. */
  recordDrift(
    app: string,
    reports: readonly Seen<Omit<DriftReport, "count" | "seenAt">>[],
    cap: number,
  ): Promise<void>;
  /** Adds violations, or counts up the ones already known; at most `cap` rows per app. */
  recordCspViolations(
    app: string,
    violations: readonly Seen<CspViolation>[],
    cap: number,
  ): Promise<void>;
  /** Removes findings, drift reports and violations last seen before `before`. Returns how many. */
  pruneReports(before: string): Promise<number>;
  /** Removes the findings of an app, of one source or decision if given. Returns how many. */
  deleteFindings(filter: { app: string; source?: string; decision?: string }): Promise<number>;
  /** Findings, last seen first. */
  listFindings(filter?: ReportFilter): Promise<FindingRecord[]>;
  /** Drift reports, last seen first. */
  listDrift(filter?: ReportFilter): Promise<DriftRecord[]>;
  /** Violations, last seen first. */
  listCspViolations(filter?: ReportFilter): Promise<CspViolationRecord[]>;
  /** Removes a finding the administrator has dealt with. It comes back when it is seen again. */
  deleteFinding(key: string): Promise<boolean>;
  /** Removes a drift report the administrator has dealt with. */
  deleteDrift(key: string): Promise<boolean>;
}

/** The event log and the digests (protocol §7, §9). */
export interface EventStore {
  /**
   * Appends events of one app to the log, in one transaction with the digests that follow from
   * them. Idempotent by event ID: an event the app already stored is a `duplicate`.
   * The caller has validated the events and computed their IDs.
   */
  appendEvents(
    app: string,
    events: readonly StoredEvent[],
    options: AppendOptions,
  ): Promise<AppendResult>;
  /** All events of one subject of the app, ordered by `occurredAt`, then `id`. */
  subjectEvents(app: string, subject: string): Promise<StoredEvent[]>;
  /** The subject's digest, or null if the app stored no event for it. */
  subjectDigest(app: string, subject: string): Promise<Hash | null>;
  /** The app's 256 bucket digests in bucket order (protocol §9). Never reads events. */
  bucketDigests(app: string): Promise<Hash[]>;
  /** One bucket of the app: its digest and its subjects with theirs (protocol §9). */
  bucket(app: string, bucket: number): Promise<BucketContent>;
  /** The last entry of the log; position 0 while the log is empty. */
  logHead(): Promise<LogAnchor>;
  /** Verifies a stretch of the hash-chained log (protocol §7, tamper evidence). */
  verifyLog(options?: VerifyLogOptions): Promise<LogVerification>;
  /** Events across apps in log order, filtered, one page at a time. For the admin API. */
  searchEvents(search?: EventSearch): Promise<EventPage>;
  /**
   * Log entries after position `after` that core received before `receivedBefore`, in log order,
   * stopping at the first entry that is newer. At most `limit`.
   */
  logEntries(after: number, receivedBefore: string, limit: number): Promise<LogEntry[]>;
  /** The entry hash at a log position, or null if there is no such entry. */
  entryHash(seq: number): Promise<Hash | null>;
}

/** Data-subject requests (protocol §11). */
export interface RequestStore {
  /** Stores a new request in state `pending`. */
  createRequest(request: RequestInput): Promise<RequestRecord>;
  /** The request with this ID, or null. */
  getRequest(id: string): Promise<RequestRecord | null>;
  /**
   * Changes a request. With `expect`, only if its status is one of those (compare and set).
   * Returns the request after the change, or null if nothing was changed.
   */
  updateRequest(
    id: string,
    patch: RequestPatch,
    expect?: readonly RequestRecord["status"][],
  ): Promise<RequestRecord | null>;
  /** Requests, sorted by deadline and ID. */
  listRequests(filter?: RequestFilter): Promise<RequestRecord[]>;
}

/** Deletion tasks: the manual steps a withdrawal or an erasure leaves (protocol §7). */
export interface DeletionTaskStore {
  /**
   * Stores tasks of one app as `open`, by their IDs. A task core already holds is left as it is.
   * Returns the outcome per task, in order. The caller has validated the tasks and computed
   * their IDs.
   */
  addDeletionTasks(
    app: string,
    tasks: readonly { id: Hash; task: DeletionTask }[],
    receivedAt: string,
  ): Promise<("stored" | "duplicate")[]>;
  /** The task with this ID, or null. */
  getDeletionTask(id: string): Promise<DeletionTaskRecord | null>;
  /** Tasks, oldest first: by `createdAt`, then `id`. */
  listDeletionTasks(filter?: DeletionTaskFilter): Promise<DeletionTaskRecord[]>;
  /**
   * Marks an open task done (compare and set). Returns the task after the change, or null if it
   * was not open or does not exist.
   */
  markDeletionTaskDone(id: string, at: string, by: string): Promise<DeletionTaskRecord | null>;
  /** How many tasks match, and how many of them are open. `status` of the filter is ignored. */
  countDeletionTasks(
    filter?: Pick<DeletionTaskFilter, "app" | "request">,
  ): Promise<DeletionTaskCount>;
  /** The counts of several erasure requests at once, by request ID. Requests without tasks are absent. */
  countDeletionTasksOf(requests: readonly string[]): Promise<Map<string, DeletionTaskCount>>;
}

/**
 * Records that wait for delivery (protocol §11, "Waiting records"): what core took from its own
 * dead-letter queue, and what the middleware and the apps report about theirs.
 */
export interface WaitingStore {
  /** Keeps a message for retry. A message already kept, by its ID, is left as it is. */
  holdMessage(message: Omit<WaitingMessage, "attempts">): Promise<void>;
  /** The messages that are due at `now`, the longest waiting first. At most `limit`. */
  dueMessages(now: string, limit: number): Promise<WaitingMessage[]>;
  /** Forgets a message that was delivered, or that has nobody to go to. */
  releaseMessage(id: string): Promise<void>;
  /** Counts one more attempt and sets when the message is tried next. */
  deferMessage(id: string, nextTryAt: string): Promise<void>;
  /** How many messages core holds, and since when the oldest waits. */
  countMessages(): Promise<WaitingCount>;
  /**
   * Keeps the report of a middleware or an app, unless core holds one that was counted later.
   * Returns the report core holds afterwards.
   */
  putWaitingReport(report: WaitingReportRecord): Promise<WaitingReportRecord>;
  /** The latest reports, sorted by app and source. */
  listWaitingReports(app?: string): Promise<WaitingReportRecord[]>;
}

/** Replay protection for single-use tokens (protocol §10: `jti`). */
export interface TokenStore {
  /** Remembers a token ID until `expiresAt`. False if it was already remembered: a replay. */
  rememberToken(key: string, expiresAt: string): Promise<boolean>;
  /** Forgets the token IDs that expired before `now`. Returns how many. */
  forgetExpiredTokens(now: string): Promise<number>;
  /**
   * Counts one write against a budget of `limit` writes that lasts until `expiresAt`. False when
   * the budget is spent; nothing is counted then.
   */
  spendWriteBudget(key: string, limit: number, expiresAt: string): Promise<boolean>;
  /** Forgets the budgets that expired before `now`. Returns how many. */
  forgetExpiredBudgets(now: string): Promise<number>;
}

/** The archive index (architecture: "R2: archive of old events"). */
export interface ArchiveStore {
  /** The archived stretches of the log, in log order. */
  listArchiveSegments(): Promise<ArchiveSegment[]>;
  /** Records a stretch that was written to the bucket. */
  addArchiveSegment(segment: ArchiveSegment): Promise<void>;
}

/** Deployment settings: the privacy contact, template variables, rights sections, plugins. */
export interface SettingsStore {
  /** A deployment setting, or null if it was never set. */
  getSetting<K extends keyof DeploymentSettings>(key: K): Promise<DeploymentSettings[K] | null>;
  /** Sets a deployment setting. */
  putSetting<K extends keyof DeploymentSettings>(
    key: K,
    value: DeploymentSettings[K],
    now: string,
  ): Promise<void>;
}

/** A handle on the deployment's store. */
export interface Store
  extends
    AppStore,
    PolicyStore,
    ProofStore,
    ReportStore,
    EventStore,
    SettingsStore,
    RequestStore,
    DeletionTaskStore,
    WaitingStore,
    TokenStore,
    ArchiveStore {
  /** Resolves to true when the database answers. */
  ping(): Promise<boolean>;
}
