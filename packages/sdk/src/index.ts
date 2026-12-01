/**
 * `@consentedge/sdk`: the integration kit's runtime for TypeScript apps on Cloudflare Workers.
 *
 * Data enters through the SDK and is labelled with declarations there. Code is tied to a
 * declaration with `declaration(id)` and runs only for a party that is entitled to it. Labelled
 * data leaves through the SDK only where its declarations allow. The app keeps a copy of its
 * parties' consent records in its own D1 database and exchanges it with core in the background;
 * no request path of the app depends on core being reachable.
 *
 * The README lists exactly which of these exports the static analyzer reads as inputs, steps,
 * outputs and declaration markers.
 */

// The entry.
export { withConsentedge, type Handlers, type Wrapped } from "./handlers.ts";
export type {
  BackgroundError,
  ExportBundle,
  ExportDownload,
  Fetcher,
  Options,
  SessionIdentity,
} from "./options.ts";

// The build module and the types taken from it.
export {
  BUILD_FILE_NAME,
  type Build,
  type BuildDeclaration,
  type BuildRoute,
  type DeclarationId,
  type DependsOn,
  type FeatureId,
  type Features,
  type Reach,
  type Register,
  type RegisteredBuild,
} from "./register.ts";

// Labels.
export { combine, field, isLabelled, Labelled, type LabelsOf, type ValueOf } from "./labelled.ts";
export { isRefused, Refused, type RefusalReason } from "./refused.ts";

// Declaration markers and what their code uses.
export {
  declaration,
  label,
  open,
  type CheckMember,
  type DeclarationMarker,
  type Step,
  type StepResult,
  type Usable,
} from "./declaration.ts";

// Inputs of a request.
export { readBody, readCookie, readHeader, readParam, readQuery } from "./input.ts";

// Stores: inputs when read, outputs when written.
export { Store } from "./stores/store.ts";
export {
  integer,
  real,
  table,
  Table,
  text,
  type Column,
  type Columns,
  type ReadOptions,
  type RowAge,
  type RowOf,
  type TableDefinition,
  type Values,
  type Where,
} from "./stores/d1.ts";
export { kv, KvStore, type Held, type KeyedDefinition } from "./stores/kv.ts";
export { r2, R2Store } from "./stores/r2.ts";
export { queue, QueueStore, type QueueDefinition } from "./stores/queue.ts";
export type { Written } from "./stores/write.ts";

// Outputs.
export { log, outbound, respond, respondRefused, type LogFields, type Plain } from "./output.ts";

// The consent query.
export {
  consentTo,
  consentToFeature,
  userConsentTo,
  userConsentToFeature,
  type ConsentAnswer,
  type FeatureAnswer,
  type UserQuery,
} from "./query.ts";

// The party of the request.
export {
  asParty,
  currentParty,
  holdingsOf,
  identify,
  maintain,
  portalUrl,
  userGuidance,
  withdraw,
} from "./session.ts";
export type { Party } from "./scope.ts";

// Background work, as results.
export type { DeletionRun } from "./deletions.ts";
export type { MaintenanceRun } from "./maintenance.ts";
export type { RetentionRun } from "./retention.ts";
export type { SyncResult } from "./sync.ts";
export { MAX_REQUEST_ATTEMPTS } from "./requests.ts";
export { DEFAULT_TABLE_PREFIX } from "./db/tables.ts";
export { SCHEMA_VERSION } from "./db/migrations.ts";

// Errors.
export {
  ConfigurationError,
  ConsentedgeError,
  CoreResponseError,
  CoreUnreachableError,
  EventRefusedError,
  InputError,
  LabelError,
  RecordRefusedError,
  ScopeError,
  type LabelViolation,
} from "./errors.ts";
