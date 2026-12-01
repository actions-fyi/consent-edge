/**
 * The extension points (architecture, "Plugins"). Each plugin declares the version of these
 * interfaces it was written against, its kind, an ID, and a Valibot schema for its configuration,
 * from which the admin dashboard builds its settings form.
 */
import type { AppSlug, DeclarationId, Hash, SubjectId, Tier, Timestamp } from "@consentedge/schema";
import type * as v from "valibot";
import type { FactsFacade, PluginContext } from "./facade.ts";
import type { PluginApiVersion } from "./version.ts";

/** The kinds of plugins. */
export const PLUGIN_KINDS = [
  "storage",
  "detection",
  "notifier",
  "consent-sync",
  "evidence-export",
  "dashboard-panel",
] as const;
/** One of {@link PLUGIN_KINDS}. */
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/** What all plugins have in common. */
export interface PluginBase<Kind extends PluginKind, Config> {
  /** The version of `@consentedge/plugin-api` the plugin was written against. */
  readonly apiVersion: PluginApiVersion;
  readonly kind: Kind;
  /** Unique among the registered plugins: lowercase letters, digits, `.`, `_`, `-`. */
  readonly id: string;
  /** Shown in the admin dashboard. */
  readonly title: string;
  /**
   * The configuration hook: validates and types the plugin's configuration. Use
   * `v.strictObject({})` for a plugin without settings. Secrets do not belong here; they are
   * Worker secrets the deployment binds.
   */
  readonly configSchema: v.GenericSchema<unknown, Config>;
}

/**
 * Storage adapter: implements core's store interface. `Store` is the interface core exports from
 * its store layer and `Bindings` the Worker bindings the adapter needs; core supplies both types
 * where it registers adapters, so this package does not depend on core. Runs in core.
 */
export interface StorageAdapter<
  Store = unknown,
  Bindings = unknown,
  Config = unknown,
> extends PluginBase<"storage", Config> {
  /** Opens the store. Called once per request or job. */
  open(bindings: Bindings, config: Config): Store;
  /** Brings the adapter's schema up to date. Called before the first `open` of an isolate. */
  migrate?(bindings: Bindings, config: Config): Promise<void>;
}

/** Something observed at runtime or in an audit (glossary: Finding). No personal data. */
export interface Detection {
  kind: "cookie" | "storage" | "script" | "host";
  /** The cookie name, storage key, script path or host. */
  name: string;
  /** The host it was observed on. */
  host?: string;
  app?: AppSlug;
  observedAt: Timestamp;
}

/** Detection source: yields detections for the findings of the admin dashboard. Runs in core. */
export interface DetectionSource<Config = unknown> extends PluginBase<"detection", Config> {
  collect(context: PluginContext<Config>): Promise<Detection[]>;
}

/**
 * What a notifier is told about. Identifiers only: no names, no addresses.
 *
 * - `policy.pending`: core saw new policy content of an app and gave it a version number. It
 *   waits for the privacy contact's decision (protocol §6).
 * - `policy.in_force`: an approved version came into force.
 * - `request.created`, `request.overdue`: a data-subject request.
 * - `deletion_tasks.created`: an app sent deletion tasks, manual steps for the privacy contact
 *   after a withdrawal or an erasure. `tasks` says how many are new. It names no party.
 */
export type Notification =
  | { type: "policy.pending"; app: AppSlug; number: number; root: Hash; tier: Tier }
  | { type: "policy.in_force"; app: AppSlug; number: number; root: Hash; tier: Tier }
  | { type: "request.created"; app: AppSlug; request: string; deadline: Timestamp }
  | { type: "request.overdue"; app: AppSlug; request: string; deadline: Timestamp }
  | { type: "deletion_tasks.created"; app: AppSlug; tasks: number };

/** Notifier: tells people about something. Runs in core through the queue, never in a request. */
export interface Notifier<Config = unknown> extends PluginBase<"notifier", Config> {
  /** Throwing makes the queue retry the notification. */
  notify(notification: Notification, context: PluginContext<Config>): Promise<void>;
}

/** A change of a party's choice for one declaration, as a consent sync receives it. */
export interface GrantChange {
  app: AppSlug;
  subject: SubjectId;
  declaration: DeclarationId;
  /** `granted`: a consent allowed it. `declined`: a consent offered it and did not. */
  state: "granted" | "declined" | "withdrawn";
  /** The declaration's revision the consent names. Absent for a withdrawal. */
  revision?: number;
  occurredAt: Timestamp;
}

/** Consent sync: mirrors grants to a newsletter or CRM tool. Runs in core through the queue. */
export interface ConsentSync<Config = unknown> extends PluginBase<"consent-sync", Config> {
  /** The declarations the sync cares about; absent means all. */
  declarations?(config: Config): readonly DeclarationId[];
  /** Throwing makes the queue retry the change. */
  sync(change: GrantChange, context: PluginContext<Config>): Promise<void>;
}

/** One requirement of an audit framework and what consentedge offers for it. */
export interface EvidenceItem {
  /** The framework's own identifier for the requirement. */
  id: string;
  title: string;
  /** The mechanisms that address the requirement. */
  mechanisms: string[];
  /** What the deployment shows right now. */
  evidence: { label: string; value: string | number | boolean }[];
}

/** The outcome of an evidence export. */
export interface EvidenceDocument {
  framework: string;
  title: string;
  generatedAt: Timestamp;
  items: EvidenceItem[];
}

/** Evidence export: maps the deployment's state to one audit framework. Runs in core. */
export interface EvidenceExport<Config = unknown> extends PluginBase<"evidence-export", Config> {
  /** The framework, e.g. `sdm-3.1`. */
  readonly framework: string;
  export(source: FactsFacade, context: PluginContext<Config>): Promise<EvidenceDocument>;
}

/** A table in a dashboard panel. */
export interface TableBlock {
  type: "table";
  title?: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string | number | boolean | null>[];
}

/** A status list in a dashboard panel. */
export interface StatusBlock {
  type: "status";
  title?: string;
  items: { label: string; state: "ok" | "warning" | "error"; detail?: string }[];
}

/** A form in a dashboard panel. Its fields come from the plugin's `configSchema`. */
export interface FormBlock {
  type: "form";
  title?: string;
  /** What submitting the form changes: the plugin's configuration. */
  target: "config";
}

/** What a dashboard panel is made of. Declarative: a plugin ships no markup and no script. */
export type PanelBlock = TableBlock | StatusBlock | FormBlock;

/** Dashboard panel: tables, forms and status in the admin dashboard, described as data. */
export interface DashboardPanel<Config = unknown> extends PluginBase<"dashboard-panel", Config> {
  render(source: FactsFacade, context: PluginContext<Config>): Promise<PanelBlock[]>;
}

/** Any plugin. Storage adapters are typed loosely here; core narrows them. */
export type Plugin =
  | StorageAdapter
  | DetectionSource
  | Notifier
  | ConsentSync
  | EvidenceExport
  | DashboardPanel;

/** The plugin type of a kind. */
export type PluginOfKind<Kind extends PluginKind> = Extract<Plugin, { kind: Kind }>;
