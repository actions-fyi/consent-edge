/**
 * Verifying requests core sends to the app (protocol §10: "Core → app: request signature,
 * verified against core's JWKS"), with core's key set cached in D1 and replay protection.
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
import { getCoreJwks } from "./core-client.ts";
import { getMeta, META, setMeta } from "./db/meta.ts";
import type { Instance } from "./instance.ts";

/** How long a cached key set is used before a failed verification may fetch it again. */
export const REFETCH_AFTER_MS = 60_000;
const KEY = "core_jwks";
const ATTEMPT_KEY = "core_jwks_attempt";

/** A key set with the time it was fetched. */
export interface CachedJwks {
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

async function cachedJwks(inst: Instance): Promise<CachedJwks | undefined> {
  const inMemory = inst.cache.get(KEY) as CachedJwks | undefined;
  if (inMemory) return inMemory;
  const stored = await getMeta(inst, META.coreJwks);
  if (stored === undefined) return undefined;
  const parsed = JSON.parse(stored) as CachedJwks;
  inst.cache.set(KEY, parsed);
  return parsed;
}

/** Fetches core's key set and caches it in D1 and in the instance. Throws if core is down. */
export async function refreshCoreJwks(inst: Instance): Promise<Jwks> {
  await inst.ready();
  const jwks = await getCoreJwks(inst);
  const cached: CachedJwks = { fetchedAt: inst.now(), jwks };
  await setMeta(inst, META.coreJwks, JSON.stringify(cached));
  inst.cache.set(KEY, cached);
  return jwks;
}

/**
 * Verifies a request from core: protocol header, signature against core's cached key set, issuer
 * (core), audience (this app), method, URL and body, and that the signature was not used before.
 *
 * The key set is fetched when none is cached, and once more when verification fails with a cached
 * set older than a minute (core may have rotated its key). Only core's own requests reach this.
 *
 * Throws {@link RequestRejectedError}.
 */
export async function verifyCoreRequest(
  inst: Instance,
  request: Request,
): Promise<VerifiedRequest> {
  await inst.ready();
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
  const options = { issuer: inst.coreIssuer, audience: inst.app, now: inst.now() };
  let claims: RequestSignatureClaims;
  try {
    let cached = await cachedJwks(inst);
    const fetchedNow = cached === undefined;
    cached ??= { fetchedAt: inst.now(), jwks: await refreshCoreJwks(inst) };
    try {
      claims = await verifySignedRequest(signed, cached.jwks, options);
    } catch (error) {
      const keyProblem =
        error instanceof AuthError &&
        (error.code === "unknown_key" || error.code === "bad_signature");
      // At most one further fetch a minute, per isolate, however many bad requests arrive.
      const lastAttempt = (inst.cache.get(ATTEMPT_KEY) as number | undefined) ?? cached.fetchedAt;
      if (!keyProblem || fetchedNow || inst.now() - lastAttempt < REFETCH_AFTER_MS) throw error;
      inst.cache.set(ATTEMPT_KEY, inst.now());
      claims = await verifySignedRequest(signed, await refreshCoreJwks(inst), options);
    }
  } catch (cause) {
    throw new RequestRejectedError("unauthorized", { cause });
  }
  // Replay protection: a signature ID is accepted once (protocol §10).
  const inserted = await inst.db
    .prepare(`INSERT OR IGNORE INTO ${inst.t.seen} (kind, id, expires_at) VALUES ('jti', ?, ?)`)
    .bind(claims.jti, new Date((claims.exp + 60) * 1000).toISOString())
    .run();
  if (inserted.meta.changes === 0) throw new RequestRejectedError("unauthorized");
  return { claims, body };
}

/** Removes replay-protection entries that can no longer matter. */
export async function pruneSeen(inst: Instance): Promise<void> {
  await inst.ready();
  await inst.db
    .prepare(`DELETE FROM ${inst.t.seen} WHERE expires_at < ?`)
    .bind(new Date(inst.now()).toISOString())
    .run();
}
