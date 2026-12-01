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

/** Apps covered by the deployment: where their keys are, where they listen, how their site is set up. */
export const apps = sqliteTable("apps", {
  /** The app slug. */
  id: text("id").primaryKey(),
  /** Where the app publishes its keys (protocol §10). */
  jwksUrl: text("jwks_url").notNull(),
  /** Base URL of the endpoints the app implements (protocol §11); null until declared. */
  baseUrl: text("base_url"),
  /** The origin of the site the middleware stands on (protocol §12); null until declared. */
  gateOrigin: text("gate_origin"),
  /** How long a consent lasts on the site: an ISO 8601 duration (protocol §7, "Validity"). */
  validity: text("validity").notNull().default("P1Y"),
  /** How long before the expiry the party is asked again: an ISO 8601 duration (protocol §7). */
  askAgainLead: text("ask_again_lead").notNull().default("P90D"),
  /** `report-only` or `enforce`: the mode of the site's Content-Security-Policy (protocol §12). */
  cspMode: text("csp_mode").notNull().default("report-only"),
  /** JSON array of the IDs of the regional rules chosen for the site; null means all shipped. */
  regionRules: text("region_rules"),
  /** JSON object of template variable values of this app; they override the deployment's. */
  variables: text("variables").notNull().default("{}"),
  /** The privacy contact of this app, if it is not the deployment's. */
  privacyContact: text("privacy_contact"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * The event log (protocol §7, §9). `seq` is the position in core's log, assigned by the writer;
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
    /** The data-subject request a request event names. */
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

/** Per-subject digests, grouped by bucket (protocol §9). */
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

/** Per-bucket digests (protocol §9). A bucket without a row is empty. */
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

/** Data-subject requests that core tracks and the app fulfils (protocol §11). */
export const requests = sqliteTable(
  "requests",
  {
    /** Core's request ID. */
    id: text("id").primaryKey(),
    app: text("app").notNull(),
    subject: text("subject").notNull(),
    /** `export` or `erasure`. */
    kind: text("kind").notNull(),
    /** For an erasure of the data of one declaration only. */
    declaration: text("declaration"),
    /** `pending`, `in_progress`, `completed` or `failed`. */
    status: text("status").notNull(),
    /** One month after creation (protocol §11). */
    deadline: text("deadline").notNull(),
    /** The ID under which the app tracks the request, once it accepted it. */
    appRequestId: text("app_request_id"),
    /** IDs of the `request_export`/`request_erasure` event and of `request_completed`. */
    event: text("event"),
    completionEvent: text("completion_event"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
    /** The status the app last reported for the request; null until it reported one. */
    reportedStatus: text("reported_status"),
    /** For an erasure: the number of deletion tasks the app says it made (protocol §7). */
    expectedTasks: integer("expected_tasks"),
  },
  (table) => [
    index("requests_app_subject").on(table.app, table.subject),
    index("requests_status_deadline").on(table.status, table.deadline),
  ],
);

/** Deployment settings as key and JSON value, e.g. the privacy contact and template variables. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * Token IDs core has accepted once and must not accept again (protocol §10: identity tokens carry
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

/**
 * Every content of an app's policy core has seen, with its lifecycle (protocol §6). A row is never
 * deleted and its content never changes.
 */
export const policies = sqliteTable(
  "policies",
  {
    app: text("app").notNull(),
    /** Given by core: 1, 2, 3, … per app. */
    number: integer("number").notNull(),
    /** The root policy hash of the content. */
    root: text("root").notNull(),
    /** `served` or `authored`. */
    source: text("source").notNull(),
    locale: text("locale").notNull(),
    /** The `PRIVACY.md` as it was observed or authored. Legal text, not a record about a subject. */
    content: text("content").notNull(),
    /** JSON array of the categories the content adds. */
    categories: text("categories").notNull(),
    /** JSON array of declaration snapshots, sorted by ID. */
    declarations: text("declarations").notNull(),
    /** The version of consentedge's own section the policy is served with. */
    ownSection: integer("own_section").notNull(),
    /** JSON object of the variable values the version was approved with; null until then. */
    variables: text("variables"),
    /** `pending`, `approved`, `in_force`, `rejected` or `superseded`. */
    state: text("state").notNull(),
    /** Tier of the change against the version it was compared with. */
    tier: text("tier").notNull(),
    /** The number of that version; null for the app's first. */
    comparedWith: integer("compared_with"),
    /** The comparison as JSON: reasons, errors and the declarations to ask again. */
    comparison: text("comparison").notNull(),
    createdAt: text("created_at").notNull(),
    approvedAt: text("approved_at"),
    /** Identity of the approver as the admin sign-in asserted it. */
    approvedBy: text("approved_by"),
    effectiveAt: text("effective_at"),
    /** When the version came into force; kept when it is superseded later. */
    inForceAt: text("in_force_at"),
    rejectedAt: text("rejected_at"),
    rejectedBy: text("rejected_by"),
    supersededAt: text("superseded_at"),
    /** When the `policy.in_force` webhook for the version was enqueued; null until then. */
    announcedAt: text("announced_at"),
  },
  (table) => [
    primaryKey({ columns: [table.app, table.number] }),
    index("policies_state_effective").on(table.state, table.effectiveAt),
    index("policies_app_state").on(table.app, table.state),
  ],
);

/**
 * Proofs of consent, kept beside the consent records and named by them (protocol §7). Removed
 * when the party's data is erased.
 */
export const consentProofs = sqliteTable(
  "consent_proofs",
  {
    app: text("app").notNull(),
    /** The ID of the consent record. */
    event: text("event").notNull(),
    subject: text("subject").notNull(),
    /** The proof as JSON; its hash is the record's `proof`. */
    proof: text("proof").notNull(),
    /** The receipt: the signature of the middleware, or of core for the privacy portal. */
    receipt: text("receipt").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.app, table.event] }),
    index("consent_proofs_subject").on(table.app, table.subject),
  ],
);

/** Findings the middleware reported, one row per thing seen (protocol §12). Names no party. */
export const findings = sqliteTable(
  "findings",
  {
    /** Hash of the app and the finding's key (`findingKey`). */
    key: text("key").primaryKey(),
    app: text("app").notNull(),
    /** `cookie`, `storage`, `script` or `host`. */
    kind: text("kind").notNull(),
    /** `unknown`, `blocked` or `outside_zone`. */
    decision: text("decision").notNull(),
    name: text("name"),
    pattern: text("pattern"),
    declaration: text("declaration"),
    host: text("host"),
    /** Where it was seen: route pattern or path, the source, and the directive for `csp`. */
    path: text("path").notNull(),
    source: text("source").notNull(),
    directive: text("directive"),
    /** How often it was seen in all reports. */
    count: integer("count").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
  },
  (table) => [index("findings_app").on(table.app, table.kind, table.lastSeenAt)],
);

/** Drift the middleware saw at run time, one row per mismatch (protocol §12). */
export const driftReports = sqliteTable(
  "drift_reports",
  {
    /** Hash of the app, kind, method, path, declarations and policy version. */
    key: text("key").primaryKey(),
    app: text("app").notNull(),
    kind: text("kind").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    /** JSON array of the declarations concerned, sorted. */
    declarations: text("declarations").notNull(),
    policyVersion: integer("policy_version"),
    count: integer("count").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
  },
  (table) => [index("drift_reports_app").on(table.app, table.lastSeenAt)],
);

/** Content-Security-Policy violations the middleware forwarded, one row per violation. */
export const cspViolations = sqliteTable(
  "csp_violations",
  {
    /** Hash of the app and the violation without count and time. */
    key: text("key").primaryKey(),
    app: text("app").notNull(),
    directive: text("directive").notNull(),
    host: text("host"),
    /** The path of the blocked script, without query. */
    path: text("path"),
    keyword: text("keyword"),
    /** The path of the page, without query. */
    page: text("page").notNull(),
    enforced: integer("enforced", { mode: "boolean" }).notNull(),
    count: integer("count").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
  },
  (table) => [index("csp_violations_app").on(table.app, table.lastSeenAt)],
);

/**
 * Deletion tasks: holdings whose deletion is a manual step for the privacy contact (protocol §7,
 * "Holdings and deletion"). A row names a party and a reference to find the data, never the data.
 */
export const deletionTasks = sqliteTable(
  "deletion_tasks",
  {
    /** The task's ID: the hash of `task` (`deletionTaskId`). */
    id: text("id").primaryKey(),
    app: text("app").notNull(),
    subject: text("subject").notNull(),
    declaration: text("declaration").notNull(),
    /** The erasure request the task belongs to; null for a withdrawal. */
    request: text("request"),
    /** The task as the app sent it, as JSON. */
    task: text("task").notNull(),
    /** `open` or `done`. */
    status: text("status").notNull(),
    /** When the app made the task. */
    createdAt: text("created_at").notNull(),
    /** When core stored it. */
    receivedAt: text("received_at").notNull(),
    doneAt: text("done_at"),
    /** Identity of who marked it done, as the admin sign-in asserted it. */
    doneBy: text("done_by"),
  },
  (table) => [
    index("deletion_tasks_app").on(table.app, table.createdAt, table.id),
    index("deletion_tasks_status").on(table.status, table.createdAt),
    index("deletion_tasks_request").on(table.request),
  ],
);

/**
 * Queue messages core could not deliver: taken from the dead-letter queue and kept here until
 * the scheduled run has delivered them (protocol §11, "Waiting records"). Nothing is lost in a
 * dead-letter queue.
 */
export const waitingMessages = sqliteTable(
  "waiting_messages",
  {
    /** The ID of the queue message, so that a message delivered twice is kept once. */
    id: text("id").primaryKey(),
    /** The kind of the message: `webhook`, `gate.poke`, `request.dispatch` or `notify`. */
    kind: text("kind").notNull(),
    /** The app the message is for; null when it names none. */
    app: text("app"),
    /** The message as it travelled on the queue, as JSON. */
    body: text("body").notNull(),
    /** Since when it waits: when the message was first sent to the queue. */
    since: text("since").notNull(),
    /** How often the scheduled run tried it. */
    attempts: integer("attempts").notNull(),
    /** Not before this moment the scheduled run tries it again. */
    nextTryAt: text("next_try_at").notNull(),
  },
  (table) => [index("waiting_messages_next").on(table.nextTryAt, table.since)],
);

/**
 * What the middleware and the app of a site report about the records they hold for retry
 * (protocol §11, "Waiting records"): the latest report of each. Names no party and no record.
 */
export const waitingReports = sqliteTable(
  "waiting_reports",
  {
    app: text("app").notNull(),
    /** `gate` or `app`. */
    source: text("source").notNull(),
    /** How many records the Worker holds for retry. */
    waiting: integer("waiting").notNull(),
    /** Since when the oldest of them waits; null when nothing waits. */
    since: text("since"),
    /** When the Worker counted. */
    reportedAt: text("reported_at").notNull(),
    receivedAt: text("received_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.app, table.source] })],
);
