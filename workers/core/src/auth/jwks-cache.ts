/**
 * Loading app key sets with caching (protocol §10: "Core is configured with the app's JWKS URL").
 *
 * Two layers: a map in the isolate, and KV for other isolates. KV holds public keys only and is a
 * cache: losing it costs one request to the app.
 */
import { AuthError, fetchJwks, JwksSchema, sha256Hex } from "@consentedge/schema";
import type { FetchLike, Jwks } from "@consentedge/schema";
import * as v from "valibot";

/** A key set that was refreshed less than this long ago is not refreshed again on demand. */
const MIN_REFRESH_INTERVAL_MS = 30_000;

/** The shortest lifetime KV accepts. */
const KV_MIN_TTL_SEC = 60;

const CachedSchema = v.object({ jwks: JwksSchema, fetchedAt: v.number() });
type Cached = v.InferOutput<typeof CachedSchema>;

const memory = new Map<string, Cached>();

/** What {@link loadJwks} needs. */
export interface JwksCacheOptions {
  cache: KVNamespace;
  fetch: FetchLike;
  now: () => number;
  ttlSec: number;
  /**
   * Skip cached copies and ask the app, unless the copy is very recent. Used when a token names a
   * key the cached set does not have: the app may have rotated its key.
   */
  refresh?: boolean;
}

/** True for URLs core will load a key set from: HTTPS, or HTTP on the local machine. */
export function isAcceptableJwksUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

async function cacheKey(url: string): Promise<string> {
  return `jwks:${await sha256Hex(url)}`;
}

/**
 * The key set published at `url`: from the isolate, from KV, or from the app, in that order.
 * Throws {@link AuthError} `jwks_unavailable` if it cannot be loaded.
 */
export async function loadJwks(url: string, options: JwksCacheOptions): Promise<Jwks> {
  const now = options.now();
  const maxAgeMs = options.refresh ? MIN_REFRESH_INTERVAL_MS : options.ttlSec * 1000;
  const fresh = (cached: Cached | undefined): cached is Cached =>
    cached !== undefined && now - cached.fetchedAt < maxAgeMs && cached.fetchedAt <= now;

  const local = memory.get(url);
  if (fresh(local)) return local.jwks;

  const key = await cacheKey(url);
  const stored = v.safeParse(CachedSchema, await options.cache.get(key, "json"));
  if (stored.success && fresh(stored.output)) {
    memory.set(url, stored.output);
    return stored.output.jwks;
  }

  if (!isAcceptableJwksUrl(url)) {
    throw new AuthError("jwks_unavailable", "The key set URL is not acceptable");
  }
  const loaded: Cached = { jwks: await fetchJwks(url, options.fetch), fetchedAt: now };
  memory.set(url, loaded);
  await options.cache.put(key, JSON.stringify(loaded), {
    expirationTtl: Math.max(KV_MIN_TTL_SEC, options.ttlSec),
  });
  return loaded.jwks;
}

/** Empties the isolate's layer of the cache. For tests. */
export function forgetJwks(): void {
  memory.clear();
}
