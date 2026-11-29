/**
 * Options of `createConsentedge` and the callbacks an app registers.
 */
import type {
  AuthorityScope,
  Hash,
  Instrument,
  Manifest,
  PurposeId,
  RequestKind,
  StoredEvent,
  SubjectId,
  Timestamp,
} from "@consentedge/schema";

/**
 * What the CLI's `build` step emits: the manifest compiled from `privacy/` and the normalised text
 * of every section, by hash. The SDK serves prompt text from `sections` (protocol §3).
 */
export interface Generated {
  manifest: Manifest;
  sections: Readonly<Record<Hash, string>>;
}

/** The data items of one store that concern a callback. */
export interface StoreItems {
  /** Store ID as the manifest declares it, e.g. `d1:summaries`. */
  store: string;
  /** The store's subject key, if it declares one. */
  subjectKey?: string;
  /** Data item names. */
  items: string[];
}

/** Argument of a per-purpose deletion callback (withdrawal or objection). */
export interface DeletionContext {
  subject: SubjectId;
  purpose: PurposeId;
  /**
   * What ended the purpose for the subject: a withdrawal, an objection, or `rejected`: core
   * refused the only consent there was, so it never counted.
   */
  reason: "withdrawn" | "objected" | "rejected";
  /** ID of the deciding event. */
  event: Hash;
  /**
   * The store items the published manifest declares for this purpose alone: the data "stored only
   * for that purpose". Items that also name another purpose are in `shared`.
   */
  exclusive: StoreItems[];
  /** Store items that name this purpose and at least one other. Not to be deleted blindly. */
  shared: StoreItems[];
}

/**
 * Deletes the data an app stores only for one purpose, for one subject. Called after the subject
 * withdrew or objected, in the app or through core. Must be idempotent: it is retried when it
 * throws.
 */
export type DeletionCallback = (context: DeletionContext) => Promise<void> | void;

/** Argument of a retention callback. */
export interface RetentionContext {
  purpose: PurposeId;
  /** The purpose's retention as declared, e.g. `P90D`. */
  retention: string;
  /** Records created before this instant are past the retention. */
  olderThan: Timestamp;
  /** The store items the manifest declares for this purpose alone. */
  exclusive: StoreItems[];
  /** Store items that name this purpose and at least one other. */
  shared: StoreItems[];
}

/** Deletes the records of one purpose that are older than its retention. Must be idempotent. */
export type RetentionCallback = (context: RetentionContext) => Promise<void> | void;

/** Scope of an erasure in one store. */
export interface EraseScope {
  subject: SubjectId;
  /** Present when only the data of one purpose is to be erased. */
  purpose?: PurposeId;
  /** With `purpose`: the store's items that name only that purpose. */
  items?: string[];
}

/** The export and erase callbacks of one store (protocol §10). */
export interface StoreHandlers {
  /** Returns everything the store holds about the subject, as JSON-serialisable data. */
  export?: (scope: { subject: SubjectId }) => Promise<unknown>;
  /** Erases the subject's data, or the data of one purpose. Must be idempotent. */
  erase?: (scope: EraseScope) => Promise<void>;
}

/** What an export produced, handed to `deliverExport`. */
export interface ExportBundle {
  /** Core's request ID. */
  request: string;
  subject: SubjectId;
  generatedAt: Timestamp;
  /** The subject's consent records as the app holds them. */
  records: StoredEvent[];
  /** What each store's `export` callback returned, by store ID. */
  stores: Record<string, unknown>;
}

/** Where a delivered export can be downloaded. */
export interface ExportDownload {
  url: string;
  expiresAt: Timestamp;
}

/** What went wrong in background work, for the app's own error reporting. */
export interface BackgroundError {
  /** Which part of the SDK failed. */
  area: "sync" | "deletion" | "request" | "retention" | "webhook";
  error: unknown;
}

/** Options of `createConsentedge`. */
export interface ConsentedgeOptions {
  /** The module the CLI's `build` step generates. */
  generated: Generated;
  /** The app slug (protocol §2). Must equal `generated.manifest.app`. */
  app: string;
  /** Core's base URL, e.g. `https://consent.example`. */
  coreUrl: string;
  /** The app's Ed25519 private key as a JWK, or the JWK as a JSON string (a Worker secret). */
  signingKey: { kty: string; crv?: string; x?: string; d?: string; kid?: string } | string;
  /** The app's own D1 database. The SDK keeps its tables there (see `tablePrefix`). */
  db: D1Database;
  /** Prefix of the SDK's tables. Defaults to `consentedge_`. */
  tablePrefix?: string;
  /** `fetch` used for core. Defaults to the global one; pass a service binding's to use it. */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Clock, in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * How long consent-based purposes keep running without a completed sync with core, in
   * milliseconds. Defaults to seven days. `null` switches the limit off.
   */
  reconciliationLimitMs?: number | null;
  /**
   * Skew window of protocol §6 in milliseconds, used until core has reported the deployment's
   * with the published manifest; from then on core's counts, so that both sides compute the same
   * grants. Defaults to five minutes.
   */
  skewWindowMs?: number;
  /**
   * Purposes this app switches off in addition to those the deployment has not enabled. Which
   * purposes the deployment has enabled (protocol §8) is read from core at every sync.
   */
  disabledPurposes?: readonly PurposeId[];
  /**
   * Before the first manifest has been fetched from core, treat the compiled-in manifest as the
   * published one. For local development without core. Defaults to `false`: nothing is published,
   * so every purpose is off.
   */
  useCompiledManifestUntilSynced?: boolean;
  /**
   * Which document an instrument's acceptance refers to. Defaults: `contract` → `terms`,
   * `processor_agreement` → `processing_agreement`, `confidentiality_terms` → `data_use`.
   */
  instrumentDocuments?: Partial<Record<Instrument, string>>;
  /** Documents that are shown, not accepted. Defaults to `["privacy_notice"]`. */
  noticeDocuments?: readonly string[];
  /** URL of the user dashboard. Defaults to `/user/` under `coreUrl`, where core serves it. */
  dashboardUrl?: string;
  /** Issuer expected in core's request signatures. Defaults to the origin of `coreUrl`. */
  coreIssuer?: string;
  /**
   * How long an isolate may reuse the manifest, document revisions and reconciliation time it read
   * from D1, in milliseconds. Defaults to 30 seconds. Writes through the same instance take
   * effect at once.
   */
  cacheTtlMs?: number;
  /** Most subjects exchanged with core in one sync run. Defaults to 100. */
  maxSubjectsPerSync?: number;
  /** Per-purpose deletion callbacks, run after a withdrawal or objection. */
  deletion?: Readonly<Record<PurposeId, DeletionCallback>>;
  /** Per-purpose retention callbacks, run by the scheduled sweep. */
  retention?: Readonly<Record<PurposeId, RetentionCallback>>;
  /** Per-store export and erase callbacks for data-subject requests, by store ID. */
  stores?: Readonly<Record<string, StoreHandlers>>;
  /** Stores an export bundle (for example in R2) and returns where to download it. */
  deliverExport?: (bundle: ExportBundle) => Promise<ExportDownload>;
  /** Told about a request core announced with `request.created`. */
  onRequestCreated?: (request: {
    id: string;
    kind: RequestKind;
    subject: SubjectId;
    purpose?: PurposeId;
    deadline: Timestamp;
  }) => Promise<void> | void;
  /** Told about failures of background work. The SDK itself logs nothing. */
  onError?: (failure: BackgroundError) => void;
}

/** Who performs an action, and by which authority (glossary: Actor, Authority). */
export interface ActorInput {
  /** The authenticated person. Defaults to the subject when the subject is a person. */
  actor?: SubjectId;
  /** The scopes the app asserts for the actor. Defaults to the scope the event type needs. */
  authority?: readonly AuthorityScope[];
}
