/**
 * Deployment configuration read from Worker variables (`wrangler.jsonc`, "vars").
 */

/** The shortest validity an administrator may set unless the deployment says otherwise: a day. */
export const DEFAULT_MIN_VALIDITY_SEC = 86_400;

/** The configuration one request works with. */
export interface CoreConfig {
  /** Core's origin: the `aud` of app tokens, the `iss` of what core signs. */
  origin: string;
  /** How far ahead of core's clock an event's `occurredAt` may be (protocol §11). */
  skewWindowMs: number;
  /** How long an app's key set is cached. */
  jwksCacheTtlSec: number;
  /** Lifetime of a user session core issues for an identity token. */
  userSessionTtlSec: number;
  /** Who may use the admin API; null when it is not configured, and then nobody may. */
  admin: OidcTrust | null;
  /** If set, the admin API answers on this hostname only (architecture, "Security"). */
  adminHostname: string | null;
  /** Events older than this many days are written to the archive; 0 switches archiving off. */
  archiveAfterDays: number;
  /** The shortest validity of a consent an administrator may set for a site, in seconds. */
  minValiditySec: number;
}

/** An OpenID Connect issuer core trusts for one purpose. */
export interface OidcTrust {
  issuer: string;
  audience: string;
  jwksUrl: string;
}

function text(value: string | undefined): string {
  return (value ?? "").trim();
}

function seconds(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/**
 * Reads the configuration. `CORE_ORIGIN` empty means the origin of the request, which is right
 * when core answers on one hostname.
 */
export function readConfig(
  env: Pick<Env, "CORE_ORIGIN" | "SKEW_WINDOW_SECONDS" | "JWKS_CACHE_TTL_SECONDS"> &
    Partial<
      Pick<
        Env,
        | "USER_SESSION_TTL_SECONDS"
        | "ADMIN_JWT_ISSUER"
        | "ADMIN_JWT_AUDIENCE"
        | "ADMIN_JWKS_URL"
        | "ADMIN_HOSTNAME"
        | "ARCHIVE_AFTER_DAYS"
        | "MIN_VALIDITY_SECONDS"
      >
    >,
  requestUrl: string,
): CoreConfig {
  const configured = text(env.CORE_ORIGIN).replace(/\/+$/, "");
  const origin = configured === "" ? new URL(requestUrl).origin : configured;
  const adminIssuer = text(env.ADMIN_JWT_ISSUER).replace(/\/+$/, "");
  const adminAudience = text(env.ADMIN_JWT_AUDIENCE);
  const adminJwks = text(env.ADMIN_JWKS_URL);
  return {
    origin,
    userSessionTtlSec: seconds(env.USER_SESSION_TTL_SECONDS, 900, 60, 3600),
    // All three values or nothing: a partly configured admin API stays closed.
    admin:
      adminIssuer && adminAudience && adminJwks
        ? { issuer: adminIssuer, audience: adminAudience, jwksUrl: adminJwks }
        : null,
    adminHostname: text(env.ADMIN_HOSTNAME).toLowerCase() || null,
    archiveAfterDays: seconds(env.ARCHIVE_AFTER_DAYS, 0, 0, 36_500),
    minValiditySec: seconds(env.MIN_VALIDITY_SECONDS, DEFAULT_MIN_VALIDITY_SEC, 1, 31_536_000),
    skewWindowMs: seconds(env.SKEW_WINDOW_SECONDS, 300, 0, 86_400) * 1000,
    jwksCacheTtlSec: seconds(env.JWKS_CACHE_TTL_SECONDS, 300, 60, 86_400),
  };
}
