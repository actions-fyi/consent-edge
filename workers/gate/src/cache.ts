/**
 * The cache for documents the middleware needs on every request: the policy in force, the route
 * map, the app's key set. A request reads from memory, then from KV, and never waits for a
 * refresh: a stale document is used while it is fetched again after the response (protocol §12:
 * "No page view waits for core").
 *
 * The one exception is a document that has never been fetched: nothing is cached anywhere, so
 * there is nothing to decide with. Then the request waits for the fetch, for a bounded time.
 */
import { errorCode, log } from "./log.ts";
import type { Runtime } from "./runtime.ts";

interface Entry<T> {
  value: T;
  /** When the value was fetched, in milliseconds. */
  at: number;
}

/** How long a request waits for a document that has never been fetched. */
export const BOOTSTRAP_TIMEOUT_MS = 2500;
/** How long after a failed or running fetch the next one starts. */
export const RETRY_AFTER_MS = 10_000;

const memory = new Map<string, Entry<unknown>>();
const attempts = new Map<string, number>();

/** Forgets what the isolate holds in memory. KV is not touched. For tests. */
export function resetMemoryCache(): void {
  memory.clear();
  attempts.clear();
}

/** The key of a document in KV and in memory: one site per app slug. */
export function cacheKey(runtime: Pick<Runtime, "config">, name: string): string {
  return `${runtime.config.app}:${name}`;
}

/** Writes a value to memory and to KV as fetched now. */
export async function storeCached<T>(runtime: Runtime, name: string, value: T): Promise<void> {
  const key = cacheKey(runtime, name);
  const entry: Entry<T> = { value, at: runtime.now };
  memory.set(key, entry);
  await runtime.env.CACHE.put(key, JSON.stringify(entry));
}

async function refresh<T>(runtime: Runtime, name: string, load: () => Promise<T>): Promise<T> {
  const key = cacheKey(runtime, name);
  attempts.set(key, runtime.now);
  const value = await load();
  await storeCached(runtime, name, value);
  return value;
}

function refreshLater<T>(runtime: Runtime, name: string, load: () => Promise<T>): void {
  const key = cacheKey(runtime, name);
  const last = attempts.get(key);
  if (last !== undefined && runtime.now - last < RETRY_AFTER_MS) return;
  runtime.waitUntil(
    refresh(runtime, name, load).catch((error: unknown) => {
      log("cache_refresh_failed", { kind: name, code: errorCode(error) });
    }),
  );
}

/**
 * Reads a cached document. Fresh from memory: returned at once. Stale, or only in KV: returned,
 * and fetched again after the response. Never fetched: the request waits up to
 * {@link BOOTSTRAP_TIMEOUT_MS} for `load`; `undefined` if that fails.
 */
export async function cached<T>(
  runtime: Runtime,
  name: string,
  load: () => Promise<T>,
): Promise<T | undefined> {
  const key = cacheKey(runtime, name);
  let entry = memory.get(key) as Entry<T> | undefined;
  if (!entry) {
    entry = (await runtime.env.CACHE.get<Entry<T>>(key, "json")) ?? undefined;
    if (entry) memory.set(key, entry);
  }
  if (entry) {
    if (runtime.now - entry.at >= runtime.config.cacheMs) refreshLater(runtime, name, load);
    return entry.value;
  }
  const last = attempts.get(key);
  if (last !== undefined && runtime.now - last < RETRY_AFTER_MS) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loading = refresh(runtime, name, load).catch((error: unknown) => {
    log("cache_bootstrap_failed", { kind: name, code: errorCode(error) });
    return undefined;
  });
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), BOOTSTRAP_TIMEOUT_MS);
  });
  // A fetch that outlives the wait still fills the cache for the next request.
  runtime.waitUntil(loading);
  const value = await Promise.race([loading, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  return value;
}

/** Forces a refresh after the response, e.g. when a token was signed with a key the set lacks. */
export function invalidate<T>(runtime: Runtime, name: string, load: () => Promise<T>): void {
  refreshLater(runtime, name, load);
}

/**
 * Runs `task` after the response, at most once per cache period and isolate. For work that only
 * reports, such as observing the app's `PRIVACY.md`.
 */
export function periodically(runtime: Runtime, name: string, task: () => Promise<void>): void {
  const key = cacheKey(runtime, `task:${name}`);
  const last = attempts.get(key);
  if (last !== undefined && runtime.now - last < runtime.config.cacheMs) return;
  attempts.set(key, runtime.now);
  runtime.waitUntil(
    task().catch((error: unknown) => {
      log("task_failed", { kind: name, code: errorCode(error) });
    }),
  );
}
