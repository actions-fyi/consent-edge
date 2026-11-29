/**
 * Verifying requests core sends to the app (protocol §9: "Request signed by core; the app
 * verifies against core's JWKS"), with core's key set cached in D1 and replay protection.
 */
import {
  AuthError,
  isSupportedProtocol,
  PROTOCOL_HEADER,
  SIGNATURE_HEADER,
  verifySignedRequest,
  type Jwks,
  type RequestSignatureClaims,
} from "@consentedge/schema";
import type { Context } from "./context.ts";
import { getCoreJwks } from "./core-client.ts";
import { getMeta, META, setMeta } from "./db/meta.ts";

/** How long a cached key set is used before a failed verification may fetch it again. */
const REFETCH_AFTER_MS = 60_000;
const KEY = "core_jwks";
const ATTEMPT_KEY = "core_jwks_attempt";

interface CachedJwks {
  fetchedAt: number;
  jwks: Jwks;
}

/** A request from core that passed verification. */
export interface VerifiedRequest {
  claims: RequestSignatureClaims;
  /** The request body as text; empty for no body. */
  body: string;
}

/** Thrown when a request is not acceptably signed. Carries no detail about the request. */
export class RequestRejectedError extends Error {
  override name = "RequestRejectedError";
  /** `unauthorized`, or `unsupported_protocol_version`. */
  readonly code: "unauthorized" | "unsupported_protocol_version";

  constructor(code: "unauthorized" | "unsupported_protocol_version", options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}

async function cachedJwks(ctx: Context): Promise<CachedJwks | undefined> {
  const inMemory = ctx.cache.get(KEY) as CachedJwks | undefined;
  if (inMemory) return inMemory;
  const stored = await getMeta(ctx, META.coreJwks);
  if (stored === undefined) return undefined;
  const parsed = JSON.parse(stored) as CachedJwks;
  ctx.cache.set(KEY, parsed);
  return parsed;
}

/** Fetches core's key set and caches it in D1 and in the instance. Throws if core is down. */
export async function refreshCoreJwks(ctx: Context): Promise<Jwks> {
  await ctx.ready();
  const jwks = await getCoreJwks(ctx);
  const cached: CachedJwks = { fetchedAt: ctx.now(), jwks };
  await setMeta(ctx, META.coreJwks, JSON.stringify(cached));
  ctx.cache.set(KEY, cached);
  return jwks;
}

/**
 * Verifies a request from core: protocol header, signature against core's cached key set, issuer
 * (core), audience (this app), method, URL and body, and that the signature was not used before.
 *
 * The key set is fetched when none is cached, and once more when verification fails with a cached
 * set older than a minute (core may have rotated its key). This is the only place a request path
 * may call core, and only core's own requests reach it.
 *
 * Throws {@link RequestRejectedError}.
 */
export async function verifyCoreRequest(ctx: Context, request: Request): Promise<VerifiedRequest> {
  await ctx.ready();
  if (!isSupportedProtocol(request.headers.get(PROTOCOL_HEADER))) {
    throw new RequestRejectedError("unsupported_protocol_version");
  }
  const body = await request.text();
  const signed = {
    method: request.method,
    url: request.url,
    body,
    signature: request.headers.get(SIGNATURE_HEADER),
  };
  const options = { issuer: ctx.coreIssuer, audience: ctx.app, now: ctx.now() };

  let claims: RequestSignatureClaims;
  try {
    let cached = await cachedJwks(ctx);
    const fetchedNow = cached === undefined;
    cached ??= { fetchedAt: ctx.now(), jwks: await refreshCoreJwks(ctx) };
    try {
      claims = await verifySignedRequest(signed, cached.jwks, options);
    } catch (error) {
      const keyProblem =
        error instanceof AuthError &&
        (error.code === "unknown_key" || error.code === "bad_signature");
      // At most one further fetch a minute, per isolate, however many bad requests arrive.
      const lastAttempt = (ctx.cache.get(ATTEMPT_KEY) as number | undefined) ?? cached.fetchedAt;
      if (!keyProblem || fetchedNow || ctx.now() - lastAttempt < REFETCH_AFTER_MS) throw error;
      ctx.cache.set(ATTEMPT_KEY, ctx.now());
      claims = await verifySignedRequest(signed, await refreshCoreJwks(ctx), options);
    }
  } catch (cause) {
    throw new RequestRejectedError("unauthorized", { cause });
  }

  // Replay protection: a signature ID is accepted once (schema README, choice 36).
  const inserted = await ctx.db
    .prepare(`INSERT OR IGNORE INTO ${ctx.t.seen} (kind, id, expires_at) VALUES ('jti', ?, ?)`)
    .bind(claims.jti, new Date((claims.exp + 60) * 1000).toISOString())
    .run();
  if (inserted.meta.changes === 0) throw new RequestRejectedError("unauthorized");
  return { claims, body };
}

/** Removes replay-protection entries that can no longer matter. */
export async function pruneSeen(ctx: Context): Promise<void> {
  await ctx.ready();
  await ctx.db
    .prepare(`DELETE FROM ${ctx.t.seen} WHERE expires_at < ?`)
    .bind(new Date(ctx.now()).toISOString())
    .run();
}
