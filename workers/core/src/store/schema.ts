/**
 * The database schema of core (architecture, "Storage"). Drizzle generates the SQL migrations in
 * `drizzle/` from this file: change it, then run `pnpm --filter @consentedge/core db:generate`.
 *
 * Conventions: timestamps are protocol timestamps (RFC 3339, UTC, milliseconds) stored as text, so
 * string order is time order. Hashes are stored in their written form `sha256:<hex>`. JSON is
 * stored as text. No column holds an IP address, a user agent or free text about a subject.
 */
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** Apps covered by the deployment: where their keys are, who may publish for them, where they listen. */
export const apps = sqliteTable("apps", {
  /** The app slug. */
  id: text("id").primaryKey(),
  /** Where the app publishes its keys (protocol §9). */
  jwksUrl: text("jwks_url").notNull(),
  /** Base URL of the endpoints the app implements (protocol §10); null until declared. */
  baseUrl: text("base_url"),
  /** JSON array of CI trust rules: `{ repository, ref, environment? }` (protocol §9). */
  ciTrust: text("ci_trust").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Submitted manifests by hash (protocol §3, §10). */
export const manifests = sqliteTable(
  "manifests",
  {
    hash: text("hash").primaryKey(),
    app: text("app").notNull(),
    /** The commit the manifest was compiled at. */
    commit: text("commit").notNull(),
    /** The manifest as JSON. */
    body: text("body").notNull(),
    /** The tier the author declared, and the minimum the comparison computed (protocol §4). */
    tier: text("tier"),
    minimumTier: text("minimum_tier"),
    submittedAt: text("submitted_at").notNull(),
    /** Set when the manifest came into force; the latest one is the app's published manifest. */
    publishedAt: text("published_at"),
  },
  (table) => [index("manifests_app_published").on(table.app, table.publishedAt)],
);

/** Every purpose an app ever declared, so that event intake can tell known from unknown. */
export const purposes = sqliteTable(
  "purposes",
  {
    app: text("app").notNull(),
    purpose: text("purpose").notNull(),
    /** The manifest that declared it first. */
    firstManifest: text("first_manifest").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.app, table.purpose] })],
);

/** Section text by hash, with its owner (protocol §3). */
export const sections = sqliteTable("sections", {
  hash: text("hash").primaryKey(),
  /** The normalised text. Legal text, not a record about a subject. */
  text: text("text").notNull(),
  /** `app`, `catalogue` or `deployer`. */
  owner: text("owner").notNull(),
  /** The app, when the owner is an app. */
  app: text("app"),
  /**
   * For a section rendered from a template: the hash of the text before its variables were
   * resolved (the hash the manifest or the placement names). Null when nothing was resolved.
   */
  source: text("source"),
  createdAt: text("created_at").notNull(),
});

/**
 * Where deployer and catalogue sections go: which document, for which app, locale and regions,
 * before or after the app's own sections. The text itself is in `sections`, by hash.
 */
export const sectionPlacements = sqliteTable(
  "section_placements",
  {
    id: text("id").primaryKey(),
    /** `deployer` or `catalogue`. */
    owner: text("owner").notNull(),
    /** The app the placement is for; null for every app. */
    app: text("app"),
    document: text("document").notNull(),
    /** Null matches every locale. */
    locale: text("locale"),
    /** JSON array of regions; null matches every region. */
    regions: text("regions"),
    /** `before` or `after` the app's sections. */
    position: text("position").notNull(),
    /** Order among the placements of one position. */
    sort: integer("sort").notNull(),
    /** Hash of the section text as the deployer wrote it. */
    hash: text("hash").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("section_placements_document").on(table.document)],
);

/** Policy versions: immutable snapshots with their lifecycle state (protocol §5). */
export const policyVersions = sqliteTable(
  "policy_versions",
  {
    /** Hash of the policy version object. */
    id: text("id").primaryKey(),
    app: text("app").notNull(),
    document: text("document").notNull(),
    locale: text("locale").notNull(),
    region: text("region").notNull(),
    /** Hash of the manifest the version was created from. */
    manifest: text("manifest").notNull(),
    /** The policy version object as JSON; `id` is its hash. */
    body: text("body").notNull(),
    /** `pending`, `approved`, `published` or `rejected`. */
    state: text("state").notNull(),
    /** Tier of the change that created the version (protocol §4). */
    tier: text("tier").notNull(),
    /** The document revision the version carries; kept outside the hashed content. */
    revision: integer("revision").notNull(),
    effectiveAt: text("effective_at").notNull(),
    createdAt: text("created_at").notNull(),
    approvedAt: text("approved_at"),
    /** Identity of the approver as the admin sign-in asserted it. */
    approvedBy: text("approved_by"),
    publishedAt: text("published_at"),
    rejectedAt: text("rejected_at"),
    /** Identity of who rejected the version, or `superseded` when a newer submission replaced it. */
    rejectedBy: text("rejected_by"),
    /** When the `policy.published` webhook for the version was enqueued; null until then. */
    announcedAt: text("announced_at"),
  },
  (table) => [
    index("policy_versions_app_document").on(table.app, table.document, table.state),
    index("policy_versions_state_effective").on(table.state, table.effectiveAt),
  ],
);

/**
 * The event log (protocol §6, §7). `seq` is the position in core's log, assigned by the writer;
 * each entry carries the hash of the previous one and its own entry hash (tamper evidence).
 */
export const events = sqliteTable(
  "events",
  {
    /** Position in the log, starting at 1, without gaps. */
    seq: integer("seq").primaryKey(),
    /** The event ID: the hash of `body`. */
    id: text("id").notNull(),
    /** The app that submitted the event; sync and digests are scoped by it. */
    app: text("app").notNull(),
    subject: text("subject").notNull(),
    type: text("type").notNull(),
    purpose: text("purpose"),
    document: text("document"),
    request: text("request"),
    occurredAt: text("occurred_at").notNull(),
    /** When core stored the entry. */
    receivedAt: text("received_at").notNull(),
    /** The event without `id`, as JSON. */
    body: text("body").notNull(),
    /** Entry hash of the entry at `seq - 1`; the genesis value for the first entry. */
    prevHash: text("prev_hash").notNull(),
    /** Hash over this entry's position, event ID, app, time of receipt and `prevHash`. */
    entryHash: text("entry_hash").notNull(),
  },
  (table) => [
    uniqueIndex("events_app_id").on(table.app, table.id),
    index("events_app_subject").on(table.app, table.subject, table.occurredAt, table.id),
    // Record search in the admin API: by subject across apps, and by time of receipt.
    index("events_subject").on(table.subject, table.seq),
    index("events_received").on(table.receivedAt),
  ],
);

/** Current state per app, subject and purpose, computed from events (glossary: Grant). */
export const grants = sqliteTable(
  "grants",
  {
    app: text("app").notNull(),
    subject: text("subject").notNull(),
    purpose: text("purpose").notNull(),
    /** Type of the deciding event: `granted`, `withdrawn` or `objected`. */
    state: text("state").notNull(),
    /** The revision the deciding event names. Whether it is current is decided on reading. */
    revision: integer("revision").notNull(),
    /** ID and time of the deciding event. */
    event: text("event").notNull(),
    occurredAt: text("occurred_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.app, table.subject, table.purpose] })],
);

/** Per-subject digests, grouped by bucket (protocol §7). */
export const digests = sqliteTable(
  "digests",
  {
    app: text("app").notNull(),
    /** First byte of the SHA-256 of the subject ID. */
    bucket: integer("bucket").notNull(),
    subject: text("subject").notNull(),
    digest: text("digest").notNull(),
    /** Number of events behind the digest. */
    events: integer("events").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.app, table.bucket, table.subject] })],
);

/** Per-bucket digests (protocol §7). A bucket without a row is empty. */
export const digestBuckets = sqliteTable(
  "digest_buckets",
  {
    app: text("app").notNull(),
    bucket: integer("bucket").notNull(),
    digest: text("digest").notNull(),
    /** Number of subjects in the bucket. */
    subjects: integer("subjects").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.app, table.bucket] })],
);

/** Data-subject requests that core tracks and the app fulfils (protocol §10). */
export const requests = sqliteTable(
  "requests",
  {
    /** Core's request ID. */
    id: text("id").primaryKey(),
    app: text("app").notNull(),
    subject: text("subject").notNull(),
    /** `export` or `erasure`. */
    kind: text("kind").notNull(),
    /** For an erasure of one purpose's data. */
    purpose: text("purpose"),
    /** `pending`, `in_progress`, `completed` or `failed`. */
    status: text("status").notNull(),
    /** One month after creation (protocol §10). */
    deadline: text("deadline").notNull(),
    /** The ID under which the app tracks the request, once it accepted it. */
    appRequestId: text("app_request_id"),
    /** IDs of the `request_export`/`request_erasure` event and of `request_completed`. */
    event: text("event"),
    completionEvent: text("completion_event"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [
    index("requests_app_subject").on(table.app, table.subject),
    index("requests_status_deadline").on(table.status, table.deadline),
  ],
);

/** Deployment settings as key and JSON value, e.g. the privacy contact. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Which purposes the deployment has enabled (protocol §8). No row means not enabled. */
export const purposeSettings = sqliteTable("purpose_settings", {
  purpose: text("purpose").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * Token IDs core has accepted once and must not accept again (protocol §9: identity tokens carry
 * `jti`). A row is deleted after the token expired. Holds no subject.
 */
export const seenTokens = sqliteTable(
  "seen_tokens",
  {
    /** `<app>:<jti>`. */
    key: text("key").primaryKey(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [index("seen_tokens_expires").on(table.expiresAt)],
);

/**
 * How many records a subject caused in the user dashboard within one window of time, to bound
 * what one signed-in user can append to the log. A row is deleted after its window ended.
 */
export const writeBudgets = sqliteTable(
  "write_budgets",
  {
    /** `<app>:<subject>:<window start>`. */
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [index("write_budgets_expires").on(table.expiresAt)],
);

/**
 * Stretches of the log that were written to the archive bucket (architecture: "R2: archive of old
 * events"). Each row anchors its stretch: the entry hash before it and the entry hash at its end.
 */
export const archiveSegments = sqliteTable("archive_segments", {
  /** Position of the first entry in the segment. */
  fromSeq: integer("from_seq").primaryKey(),
  /** Position of the last entry in the segment. */
  toSeq: integer("to_seq").notNull(),
  /** Entry hash of the entry before the segment; the genesis value for the first segment. */
  prevHash: text("prev_hash").notNull(),
  /** Entry hash of the segment's last entry. */
  headHash: text("head_hash").notNull(),
  /** Object key in the archive bucket. */
  objectKey: text("object_key").notNull(),
  /** SHA-256 of the object's bytes, written `sha256:<hex>`. */
  objectHash: text("object_hash").notNull(),
  archivedAt: text("archived_at").notNull(),
});
