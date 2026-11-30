/**
 * What a plugin is given to work with. Plugins receive scoped facades, never raw bindings: a
 * plugin cannot reach the database, another plugin's cache entries or core's signing key.
 */

/** A key-value cache scoped to one plugin. Not a store of records: entries may vanish. */
export interface PluginCache {
  get(key: string): Promise<string | null>;
  /** `ttlSec` is at least 60. */
  put(key: string, value: string, ttlSec: number): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Outbound HTTP as a plugin gets it: a request with a method, headers and a text body. */
export type PluginFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<Response>;

/** What every plugin function receives. */
export interface PluginContext<Config = unknown> {
  /** The plugin's configuration, parsed with its `configSchema`. */
  readonly config: Config;
  /** Now, in milliseconds since the epoch. */
  now(): number;
  /** Outbound HTTP. The deployment's network settings decide what is reachable. */
  readonly fetch: PluginFetch;
  /** The plugin's own cache. */
  readonly cache: PluginCache;
}

/** Facts about a deployment that evidence exports and dashboard panels may read. No records. */
export interface DeploymentFacts {
  /** Whether setup named a privacy contact. */
  privacyContactNamed: boolean;
  /** Whether the admin sign-in is configured. */
  adminSignInConfigured: boolean;
  /** Registered apps. */
  apps: number;
  /** Apps with a policy version in force. */
  policiesInForce: number;
  /** Policy versions that await the privacy contact's decision. */
  pendingPolicyVersions: number;
  /** Result of verifying the start of the hash-chained log. */
  log: { ok: boolean; checked: number; complete: boolean };
  /** The archive index checked against the live log. */
  archive: { ok: boolean; segments: number };
  /** Data-subject requests that are not completed, and those past their deadline. */
  requests: { open: number; overdue: number };
}

/** Read access for evidence exports and dashboard panels. */
export interface FactsFacade {
  facts(): Promise<DeploymentFacts>;
}
