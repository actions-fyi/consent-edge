/**
 * `createConsentedge`: the SDK as one object, bound to an app's configuration.
 */
import {
  hashManifest,
  type Ed25519PublicJwk,
  type Manifest,
  type PurposeId,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import type { MiddlewareHandler } from "hono";
import type { ConsentedgeOptions } from "./config.ts";
import { createContext } from "./context.ts";
import { processDeletions, type DeletionRun } from "./deletions.ts";
import {
  decide,
  decideAll,
  decideFeature,
  type CheckOptions,
  type Decision,
  type FeatureDecision,
} from "./entitlements.ts";
import { NotEntitledError } from "./errors.ts";
import {
  check,
  guard,
  middleware,
  type GuardResult,
  type GuardTarget,
  type MiddlewareOptions,
} from "./guard.ts";
import { createHandler, type AppHandler, type HandlerOptions } from "./http.ts";
import { appJwks, dashboardUrl, mintDashboardToken, type DashboardTokenInput } from "./identity.ts";
import {
  fieldNotices,
  filterInput,
  type FieldNotice,
  type FilteredInput,
  type FilterOptions,
} from "./input.ts";
import { runMaintenance, type MaintenanceRun } from "./maintenance.ts";
import { flushOutbox, outboxCounts, type Delivery } from "./outbox.ts";
import {
  markAnnounced,
  pendingPrompts,
  type PendingPrompt,
  type PromptOptions,
} from "./prompts.ts";
import {
  recordAcceptance,
  recordGrant,
  recordNoticeShown,
  recordObjection,
  recordWithdrawal,
  type AcceptInput,
  type DocumentRecordInput,
  type EndPurposeInput,
  type PurposeRecordInput,
} from "./record.ts";
import { processRequests } from "./requests.ts";
import { sweepRetention, type RetentionRun } from "./retention.ts";
import { subjectEvents } from "./state/events.ts";
import { loadSnapshot, reconciliationOverdue } from "./state/snapshot.ts";
import { checkedStore, type CheckedStore } from "./storage.ts";
import { sync, type SyncOptions, type SyncResult } from "./sync.ts";

/** Where the app stands with core. All from local state. */
export interface Status {
  /** Hash of the published manifest the app works with; `null` if none is known. */
  manifest: string | null;
  /**
   * Whether that manifest declares what this build was compiled with: the same purposes, stores,
   * lowering and features. The commit a manifest is stamped with is not compared.
   */
  manifestIsCompiled: boolean;
  /** When the last complete sync finished; `null` if there was none. */
  reconciledAt: string | null;
  /** Whether the reconciliation limit has passed, so that consent-based purposes are off. */
  reconciliationOverdue: boolean;
  /**
   * Outbox entries waiting for core (`retrying` of them were refused for a reason that may pass
   * and are offered again), and entries core refused for good.
   */
  outbox: { pending: number; retrying: number; rejected: number };
}

/** The SDK, bound to one app. See the package README for a tour. */
export interface Consentedge {
  /** Creates or updates the SDK's tables now. Otherwise this happens at first use. */
  migrate(): Promise<void>;

  /** Records consent to a purpose. Effective at once; sent to core later. */
  grant(input: PurposeRecordInput): Promise<StoredEvent>;
  /** Records a withdrawal. The purpose is off at once and its deletion callback runs. */
  withdraw(input: EndPurposeInput): Promise<StoredEvent>;
  /** Records an objection. The purpose is off at once and its deletion callback runs. */
  object(input: EndPurposeInput): Promise<StoredEvent>;
  /** Records the acceptance of a document at its published revision. */
  accept(input: AcceptInput): Promise<StoredEvent>;
  /** Records that a notice was shown. */
  noticeShown(input: DocumentRecordInput): Promise<StoredEvent>;
  /** The events the app holds for a subject. */
  events(subject: SubjectId): Promise<StoredEvent[]>;

  /** Whether a purpose may run for a subject now (protocol §8). */
  entitled(subject: SubjectId, purpose: PurposeId, options?: CheckOptions): Promise<boolean>;
  /** The same with the reason. */
  decide(subject: SubjectId, purpose: PurposeId, options?: CheckOptions): Promise<Decision>;
  /** The decision on every published purpose. */
  decisions(subject: SubjectId, options?: CheckOptions): Promise<Decision[]>;
  /** Whether all purposes of a feature are entitled. */
  featureEntitled(subject: SubjectId, feature: string, options?: CheckOptions): Promise<boolean>;
  /** The same with the decisions on the feature's purposes. */
  decideFeature(
    subject: SubjectId,
    feature: string,
    options?: CheckOptions,
  ): Promise<FeatureDecision>;
  /** Throws {@link NotEntitledError} unless the target is entitled. */
  require(subject: SubjectId, target: GuardTarget, options?: CheckOptions): Promise<void>;
  /** Checks a purpose, a feature or the purposes of a route. */
  check(subject: SubjectId, target: GuardTarget, options?: CheckOptions): Promise<GuardResult>;
  /** Plain guard: `null` when entitled, otherwise a 403 response to return. */
  guard(subject: SubjectId, target: GuardTarget, options?: CheckOptions): Promise<Response | null>;
  /** Hono middleware guard. */
  middleware(options: MiddlewareOptions): MiddlewareHandler;

  /** What to show the subject at its next sign-in. */
  pendingPrompts(subject: SubjectId, options?: PromptOptions): Promise<PendingPrompt[]>;
  /** Marks optional purposes as announced to the subject. */
  markAnnounced(subject: SubjectId, purposes: readonly PurposeId[]): Promise<void>;

  /** Sends the outbox to core. Throws if core cannot be reached. */
  flushOutbox(): Promise<Delivery>;
  /** Runs the sync procedure. Never throws because of core. */
  sync(options?: SyncOptions): Promise<SyncResult>;
  /** Carries out deletions owed after withdrawals. */
  processDeletions(): Promise<DeletionRun>;
  /** Works on open data-subject requests. */
  processRequests(): Promise<{ completed: number; open: number }>;
  /** Runs the retention callbacks. */
  sweepRetention(): Promise<RetentionRun>;
  /**
   * Everything above in one call, for the Worker's `scheduled` handler:
   * `scheduled: (_controller, _env, ctx) => ctx.waitUntil(consentedge.scheduled())`.
   */
  scheduled(): Promise<MaintenanceRun>;
  /** Where the app stands with core. */
  status(): Promise<Status>;

  /** The handler for the endpoints core calls: export, erase, requests, webhooks, key set. */
  handler(options?: HandlerOptions): AppHandler;

  /** Mints an identity token for the user dashboard. */
  mintDashboardToken(input: DashboardTokenInput): Promise<string>;
  /** The user dashboard URL with a fresh identity token in the fragment. */
  dashboardUrl(input: DashboardTokenInput): Promise<string>;
  /** The app's public key set. */
  jwks(): Promise<{ keys: Ed25519PublicJwk[] }>;

  /** Checked writes to a declared store. `db` defaults to the SDK's database. */
  store(id: string, db?: D1Database): CheckedStore;
  /** Drops the fields of a request body the route is not declared to collect. */
  filterInput<T extends Record<string, unknown>>(
    route: string,
    body: T,
    options?: FilterOptions,
  ): Promise<FilteredInput<T>>;
  /** Per form field of a route: the collecting purposes with retention, recipients and text. */
  fieldNotices(
    route: string,
    fields: readonly string[] | Readonly<Record<string, string>>,
  ): Promise<FieldNotice[]>;
}

/**
 * True when two manifests declare the same: equal canonical form, whatever the order of their
 * members, and whatever commit each is stamped with. A module checked into the repository
 * carries a placeholder commit, the manifest CI pushes carries the real one.
 */
async function sameDeclarations(a: Manifest, b: Manifest): Promise<boolean> {
  return (await hashManifest({ ...a, commit: b.commit })) === (await hashManifest(b));
}

/**
 * Creates the SDK for one app. Does no I/O: the tables are created at first use, the signing key
 * is imported when first needed. Create it once per isolate, or per request; both are cheap.
 *
 * Throws {@link ConfigurationError} for options it cannot use.
 */
export function createConsentedge(options: ConsentedgeOptions): Consentedge {
  const ctx = createContext(options);
  return {
    migrate: () => ctx.ready(),

    grant: (input) => recordGrant(ctx, input),
    withdraw: (input) => recordWithdrawal(ctx, input),
    object: (input) => recordObjection(ctx, input),
    accept: (input) => recordAcceptance(ctx, input),
    noticeShown: (input) => recordNoticeShown(ctx, input),
    events: (subject) => subjectEvents(ctx, subject),

    entitled: async (subject, purpose, checkOptions) =>
      (await decide(ctx, subject, purpose, checkOptions)).entitled,
    decide: (subject, purpose, checkOptions) => decide(ctx, subject, purpose, checkOptions),
    decisions: (subject, checkOptions) => decideAll(ctx, subject, checkOptions),
    featureEntitled: async (subject, feature, checkOptions) =>
      (await decideFeature(ctx, subject, feature, checkOptions)).entitled,
    decideFeature: (subject, feature, checkOptions) =>
      decideFeature(ctx, subject, feature, checkOptions),
    async require(subject, target, checkOptions) {
      const result = await check(ctx, subject, target, checkOptions);
      if (result.refused) throw new NotEntitledError(result.refused.purpose, result.refused.reason);
    },
    check: (subject, target, checkOptions) => check(ctx, subject, target, checkOptions),
    guard: (subject, target, checkOptions) => guard(ctx, subject, target, checkOptions),
    middleware: (middlewareOptions) => middleware(ctx, middlewareOptions),

    pendingPrompts: (subject, promptOptions) => pendingPrompts(ctx, subject, promptOptions),
    markAnnounced: (subject, purposes) => markAnnounced(ctx, subject, purposes),

    flushOutbox: () => flushOutbox(ctx),
    sync: (syncOptions) => sync(ctx, syncOptions),
    processDeletions: () => processDeletions(ctx),
    processRequests: () => processRequests(ctx),
    sweepRetention: () => sweepRetention(ctx),
    scheduled: () => runMaintenance(ctx),
    async status() {
      const snapshot = await loadSnapshot(ctx);
      return {
        manifest: snapshot.manifestHash,
        manifestIsCompiled:
          snapshot.manifest !== null &&
          (await sameDeclarations(snapshot.manifest, ctx.generated.manifest)),
        reconciledAt:
          snapshot.reconciledAt === null ? null : new Date(snapshot.reconciledAt).toISOString(),
        reconciliationOverdue: reconciliationOverdue(ctx, snapshot),
        outbox: await outboxCounts(ctx),
      };
    },

    handler: (handlerOptions) => createHandler(ctx, handlerOptions),

    mintDashboardToken: (input) => mintDashboardToken(ctx, input),
    dashboardUrl: (input) => dashboardUrl(ctx, input),
    jwks: () => appJwks(ctx),

    store: (id, db) => checkedStore(ctx, id, db),
    filterInput: (route, body, filterOptions) => filterInput(ctx, route, body, filterOptions),
    fieldNotices: (route, fields) => fieldNotices(ctx, route, fields),
  };
}
