/**
 * The store interface: everything core knows about its database. The rest of core depends on this
 * interface only, so it is also the seam for another storage adapter (architecture, "Plugins":
 * "Storage adapter: implements the store interface").
 */
import type { Hash, StoredEvent } from "@consentedge/schema";
import type { LogAnchor } from "../log/chain.ts";
import type { LogEntry } from "../log/chain.ts";
import type {
  ArchiveSegment,
  BatchPublication,
  EventPage,
  EventSearch,
  PlacementRecord,
  PolicyVersionSearch,
  PolicyVersionTransition,
  PurposeSetting,
  RequestFilter,
  RequestInput,
  RequestPatch,
  RequestRecord,
  AppendOptions,
  AppendResult,
  AppInput,
  AppRecord,
  BucketContent,
  DeploymentSettings,
  GrantRecord,
  LogVerification,
  ManifestRecord,
  ManifestSave,
  PolicyVersionFilter,
  PolicyVersionRow,
  SectionInput,
  SectionRecord,
  VerifyLogOptions,
} from "./types.ts";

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
   * manifest. Whoever registers the slug next would read it.
   */
  appHasRecords(id: string): Promise<boolean>;
}

/** Manifests, sections and policy versions (protocol §3, §5, §10). */
export interface PolicyStore {
  /**
   * Stores a manifest by hash and records its purposes as known for the app. Storing the same
   * hash again changes nothing.
   */
  saveManifest(input: ManifestSave): Promise<void>;
  /** The manifest with this hash, or null. */
  getManifest(hash: Hash): Promise<ManifestRecord | null>;
  /** Marks a stored manifest of the app as in force from `at`. False if there is no such manifest. */
  publishManifest(app: string, hash: Hash, at: string): Promise<boolean>;
  /** The app's published manifest: the one that came into force last. Null if none did. */
  getPublishedManifest(app: string): Promise<ManifestRecord | null>;
  /** Stores section texts by hash. A hash that is already stored is left as it is. */
  putSections(sections: readonly SectionInput[]): Promise<void>;
  /** The stored sections among the given hashes. */
  getSections(hashes: readonly Hash[]): Promise<SectionRecord[]>;
  /**
   * Stores a new policy version. A version whose ID is already stored is left exactly as it is
   * ("A published version never changes"; its lifecycle moves through
   * {@link transitionPolicyVersion} only). False if it was already stored.
   */
  createPolicyVersion(row: PolicyVersionRow): Promise<boolean>;
  /**
   * Publishes a batch in one transaction: its versions become `published` (each only if it is
   * still `approved`), its manifest comes into force, and purposes without a setting get one.
   * Returns the IDs of the versions that were moved.
   */
  publishBatch(publication: BatchPublication): Promise<Hash[]>;
  /**
   * Records that a published version was announced, only if it was not before (compare and set).
   * False if it already was.
   */
  markAnnounced(id: Hash, at: string): Promise<boolean>;
  /** Takes the announcement mark back, after enqueuing the webhook failed. */
  clearAnnounced(id: Hash): Promise<void>;
  /**
   * The highest revision each purpose of the app ever had in a manifest that came into force,
   * including purposes no manifest declares any more.
   */
  publishedRevisions(app: string): Promise<Record<string, number>>;
  /** The policy version with this ID, or null. */
  getPolicyVersion(id: Hash): Promise<PolicyVersionRow | null>;
  /** The app's policy versions, sorted by effective date and ID. */
  listPolicyVersions(app: string, filter?: PolicyVersionFilter): Promise<PolicyVersionRow[]>;
  /** Policy versions across apps, sorted by effective date, creation time and ID. */
  findPolicyVersions(filter?: PolicyVersionSearch): Promise<PolicyVersionRow[]>;
  /**
   * Moves a policy version from one lifecycle state to another and sets the given fields, only if
   * it is still in state `from` (compare and set). False if it was not.
   */
  transitionPolicyVersion(
    id: Hash,
    from: PolicyVersionRow["state"],
    to: PolicyVersionTransition,
  ): Promise<boolean>;
  /** The rendered sections whose `source` is among the given hashes. */
  getSectionsBySource(sources: readonly Hash[]): Promise<SectionRecord[]>;
  /** All placements of deployer and catalogue sections, sorted by document, position and order. */
  listPlacements(): Promise<PlacementRecord[]>;
  /** The placement with this ID, or null. */
  getPlacement(id: string): Promise<PlacementRecord | null>;
  /** Creates or replaces a placement. */
  putPlacement(placement: PlacementRecord): Promise<void>;
  /** Removes a placement. The section text stays. False if there was none. */
  deletePlacement(id: string): Promise<boolean>;
  /** Which of the given purposes any manifest of the app ever declared. */
  knownPurposes(app: string, purposes: readonly string[]): Promise<Set<string>>;
  /** Which of the given documents the app has a policy version for, in any state. */
  knownDocuments(app: string, documents: readonly string[]): Promise<Set<string>>;
}

/** The event log, grants and digests (protocol §6, §7). */
export interface EventStore {
  /**
   * Appends events of one app to the log, in one transaction with the grants and digests that
   * follow from them. Idempotent by event ID: an event the app already stored is a `duplicate`.
   * The caller has validated the events and computed their IDs.
   */
  appendEvents(
    app: string,
    events: readonly StoredEvent[],
    options: AppendOptions,
  ): Promise<AppendResult>;
  /** All events of one subject of the app, ordered by `occurredAt`, then `id`. */
  subjectEvents(app: string, subject: string): Promise<StoredEvent[]>;
  /** The subject's `accepted` and `notice_shown` events, ordered by `occurredAt`, then `id`. */
  subjectDocumentEvents(app: string, subject: string): Promise<StoredEvent[]>;
  /** The subject's digest, or null if the app stored no event for it. */
  subjectDigest(app: string, subject: string): Promise<Hash | null>;
  /** The stored grants of one subject, sorted by purpose. */
  getGrants(app: string, subject: string): Promise<GrantRecord[]>;
  /** The app's 256 bucket digests in bucket order (protocol §7). Never reads events. */
  bucketDigests(app: string): Promise<Hash[]>;
  /** One bucket of the app: its digest and its subjects with theirs (protocol §7). */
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

/** Data-subject requests (protocol §10; legal rule R1). */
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

/** Replay protection for single-use tokens (protocol §9: `jti`). */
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

/** Deployment settings (protocol §8: "the deployment has the purpose enabled"). */
export interface SettingsStore {
  /** A deployment setting, or null if it was never set. */
  getSetting<K extends keyof DeploymentSettings>(key: K): Promise<DeploymentSettings[K] | null>;
  /** Sets a deployment setting. */
  putSetting<K extends keyof DeploymentSettings>(
    key: K,
    value: DeploymentSettings[K],
    now: string,
  ): Promise<void>;
  /** Which of the given purposes the deployment has enabled. A purpose never set is not enabled. */
  enabledPurposes(purposes: readonly string[]): Promise<Set<string>>;
  /** Enables or disables a purpose for the deployment. */
  setPurposeEnabled(purpose: string, enabled: boolean, now: string): Promise<void>;
  /** Sets the purposes that have no setting yet; existing settings are left as they are. */
  initPurposeSettings(
    purposes: readonly { purpose: string; enabled: boolean }[],
    now: string,
  ): Promise<void>;
  /** The settings of the given purposes that have one. */
  purposeSettings(purposes: readonly string[]): Promise<PurposeSetting[]>;
}

/** A handle on the deployment's store. */
export interface Store
  extends AppStore, PolicyStore, EventStore, SettingsStore, RequestStore, TokenStore, ArchiveStore {
  /** Resolves to true when the database answers. */
  ping(): Promise<boolean>;
}
