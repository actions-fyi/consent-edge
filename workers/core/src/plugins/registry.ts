/**
 * The plugins of this build of core: the built-in ones, and those the build variable
 * `CONSENTEDGE_PLUGINS` selected (`scripts/generate-plugins.mjs` writes `plugins.generated.ts`).
 */
import { createRegistry } from "@consentedge/plugin-api";
import type {
  DeploymentFacts,
  FactsFacade,
  PluginCache,
  PluginContext,
  PluginRegistry,
} from "@consentedge/plugin-api";
import { toTimestamp } from "@consentedge/schema";
import { checkArchive } from "../archive/archive.ts";
import type { CoreConfig } from "../config.ts";
import type { Deps } from "../env.ts";
import type { Store } from "../store/index.ts";
import { plugins } from "./plugins.generated.ts";
import { webhookNotifier } from "./notify-webhook.ts";
import { sdmEvidenceExport } from "./sdm.ts";

let registry: PluginRegistry | undefined;

/** The registry of this build. Built once per isolate; a plugin that cannot register throws. */
export function pluginRegistry(): PluginRegistry {
  registry ??= createRegistry([sdmEvidenceExport, webhookNotifier, ...plugins]);
  return registry;
}

/** A plugin's own corner of the cache namespace. */
export function pluginCache(cache: KVNamespace, plugin: string): PluginCache {
  const key = (name: string): string => `plugin:${plugin}:${name}`;
  return {
    get: (name) => cache.get(key(name)),
    put: (name, value, ttlSec) =>
      cache.put(key(name), value, { expirationTtl: Math.max(60, ttlSec) }),
    delete: (name) => cache.delete(key(name)),
  };
}

/**
 * The context a plugin function receives. Its `fetch` goes out the way core's calls to apps do:
 * no redirects are followed, and the other side gets ten seconds.
 */
export function pluginContext<Config>(
  plugin: string,
  config: Config,
  deps: Pick<Deps, "send" | "now">,
  cache: KVNamespace,
): PluginContext<Config> {
  return {
    config,
    now: deps.now,
    fetch: (url, init) => deps.send(new Request(url, init)),
    cache: pluginCache(cache, plugin),
  };
}

/** The read access evidence exports and dashboard panels get: counts and checks, no records. */
export function factsFacade(
  store: Store,
  bucket: R2Bucket,
  config: Pick<CoreConfig, "admin">,
  now: number,
): FactsFacade {
  return {
    async facts(): Promise<DeploymentFacts> {
      const [contact, apps, inForce, pending, log, archive, open, overdue, tasks, held, reports] =
        await Promise.all([
          store.getSetting("privacy_contact"),
          store.listApps(),
          store.findPolicies({ state: "in_force" }),
          store.findPolicies({ state: "pending" }),
          store.verifyLog({ limit: 5000 }),
          checkArchive(store, bucket),
          store.listRequests({ open: true, limit: 500 }),
          store.listRequests({ overdueAt: toTimestamp(now), limit: 500 }),
          store.countDeletionTasks(),
          store.countMessages(),
          store.listWaitingReports(),
        ]);
      const waitingSince = [held.since, ...reports.map((report) => report.since)]
        .filter((since) => since !== null)
        .toSorted()[0];
      return {
        privacyContactNamed: contact !== null,
        adminSignInConfigured: config.admin !== null,
        apps: apps.length,
        policiesInForce: inForce.length,
        pendingPolicyVersions: pending.length,
        log: { ok: log.ok, checked: log.checked, complete: log.ok && log.complete },
        archive: { ok: archive.ok, segments: archive.segments },
        requests: { open: open.length, overdue: overdue.length },
        deletionTasks: { open: tasks.open, oldestOpen: tasks.oldestOpen },
        waiting: {
          core: held.waiting,
          reported: reports.reduce((sum, report) => sum + report.waiting, 0),
          since: waitingSince ?? null,
        },
      };
    },
  };
}
