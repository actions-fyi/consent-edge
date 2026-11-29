/**
 * Verification of tokens from an OpenID Connect issuer core trusts: GitHub Actions for CI, and
 * Cloudflare Access or another identity provider for the admin API (protocol §9).
 */
import { AuthError, verifyWithJwks } from "@consentedge/schema";
import type { FetchLike } from "@consentedge/schema";
import type { OidcTrust } from "../config.ts";
import { loadJwks } from "./jwks-cache.ts";

/** What {@link verifyOidcToken} needs besides the token and the trust. */
export interface OidcContext {
  cache: KVNamespace;
  fetch: FetchLike;
  now: () => number;
  /** How long the issuer's key set is cached, in seconds. */
  ttlSec: number;
}

/**
 * Verifies a JWT against the issuer's published keys: signature (RS256, as GitHub and Cloudflare
 * Access sign, or EdDSA), `iss`, `aud`, `exp` and `nbf`. The key set is cached like an app's; a
 * token that names a key the cached set lacks makes core load the set once more. Returns the
 * claims. Throws `AuthError`.
 */
export async function verifyOidcToken(
  token: string,
  trust: OidcTrust,
  context: OidcContext,
): Promise<Record<string, unknown>> {
  const keys = (refresh: boolean) =>
    loadJwks(trust.jwksUrl, {
      cache: context.cache,
      fetch: context.fetch,
      now: context.now,
      ttlSec: context.ttlSec,
      refresh,
    });
  const check = {
    algorithms: ["RS256", "EdDSA"] as const,
    issuer: trust.issuer,
    audience: trust.audience,
    now: context.now(),
  };
  try {
    return (await verifyWithJwks(token, await keys(false), check)).claims;
  } catch (error) {
    const rotated =
      error instanceof AuthError &&
      (error.code === "unknown_key" || error.code === "bad_signature");
    if (!rotated) throw error;
    return (await verifyWithJwks(token, await keys(true), check)).claims;
  }
}
