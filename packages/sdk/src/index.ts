/**
 * `@consentedge/sdk`: the integration kit's runtime for TypeScript apps on Cloudflare Workers.
 *
 * The SDK keeps the app's grant state in the app's own D1 database, answers entitlement checks
 * from it, and talks to core only in the background, through the protocol in
 * `@consentedge/schema`. No request path of the app depends on core being reachable.
 */
export { createConsentedge, type Consentedge, type Status } from "./consentedge.ts";
export type {
  ActorInput,
  BackgroundError,
  ConsentedgeOptions,
  DeletionCallback,
  DeletionContext,
  EraseScope,
  ExportBundle,
  ExportDownload,
  Generated,
  RetentionCallback,
  RetentionContext,
  StoreHandlers,
  StoreItems,
} from "./config.ts";
export { DEFAULT_RECONCILIATION_LIMIT_MS } from "./context.ts";
export { DEFAULT_TABLE_PREFIX } from "./db/tables.ts";
export { SCHEMA_VERSION } from "./db/migrations.ts";
export {
  purposesWithoutDeletion,
  purposesWithoutRetention,
  storesWithoutErase,
} from "./coverage.ts";
export { purposesForRoute, purposeStoreItems, routeMatches } from "./declared.ts";
export type { DeletionRun } from "./deletions.ts";
export type { CheckOptions, Decision, FeatureDecision } from "./entitlements.ts";
export {
  ConfigurationError,
  ConsentedgeError,
  CoreResponseError,
  CoreUnreachableError,
  EventRefusedError,
  InvalidEventError,
  MissingCallbackError,
  NotEntitledError,
  RecordRefusedError,
  StorageRefusedError,
  UnknownDeclarationError,
  type DecisionReason,
  type RecordRefusalCode,
  type StorageRefusal,
  type StorageRefusalReason,
} from "./errors.ts";
export type { GuardResult, GuardTarget, MiddlewareOptions } from "./guard.ts";
export type { AppHandler, HandlerOptions } from "./http.ts";
export type { DashboardTokenInput } from "./identity.ts";
export type { FieldNotice, FieldPurpose, FilteredInput, FilterOptions } from "./input.ts";
export type { MaintenanceRun } from "./maintenance.ts";
export type { Delivery } from "./outbox.ts";
export type { PendingPrompt, PromptOptions, PromptSection } from "./prompts.ts";
export type {
  AcceptInput,
  DocumentRecordInput,
  EndPurposeInput,
  PurposeRecordInput,
  RecordInput,
} from "./record.ts";
export { MAX_REQUEST_ATTEMPTS } from "./requests.ts";
export type { RetentionRun } from "./retention.ts";
export type { CheckedStore, CheckedWrite } from "./storage.ts";
export type { SyncOptions, SyncResult } from "./sync.ts";
export type { Deferrer } from "./webhook.ts";
