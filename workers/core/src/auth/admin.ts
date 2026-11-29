/**
 * Authentication of the admin API (protocol §9: "Cloudflare Access JWT, or OIDC").
 *
 * Issuer, audience and key set URL come from variables. A deployment that has not set all three
 * refuses every admin request: there is no default sign-in and no shared secret.
 */
import type { Context, MiddlewareHandler } from "hono";
import type { AdminCaller, CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { bearerToken } from "./app-token.ts";
import { verifyOidcToken } from "./oidc.ts";
import { forbidden, unauthorized, verified } from "./refusal.ts";

/** The header Cloudflare Access puts its JWT in. */
export const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";

function adminToken(c: Context<CoreEnv>): string | undefined {
  const fromAccess = c.req.header(ACCESS_JWT_HEADER)?.trim();
  return fromAccess && /^[A-Za-z0-9._-]+$/.test(fromAccess) ? fromAccess : bearerToken(c);
}

/** The identity an admin token asserts: its `email` in lower case, or else its `sub`. */
export function adminIdentity(claims: Record<string, unknown>): string | undefined {
  const { email, sub } = claims;
  if (typeof email === "string" && email.trim() !== "") return email.trim().toLowerCase();
  return typeof sub === "string" && sub !== "" ? sub : undefined;
}

/**
 * Requires a valid admin token, from the `Cf-Access-Jwt-Assertion` header or as a bearer token,
 * and sets `c.var.admin`. Answers:
 *
 * - 404 when `ADMIN_HOSTNAME` is set and the request came in on another hostname;
 * - 403 `admin_not_configured` when the admin sign-in is not configured;
 * - 401 with the reason when the token is missing or not acceptable.
 */
export function requireAdmin(): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const { config, deps } = c.var;
    if (
      config.adminHostname !== null &&
      new URL(c.req.url).hostname.toLowerCase() !== config.adminHostname
    ) {
      throw new HttpProblem("not_found");
    }
    const trust = config.admin;
    if (trust === null) {
      throw forbidden(
        "admin_not_configured",
        "The admin sign-in is not configured: set ADMIN_JWT_ISSUER, ADMIN_JWT_AUDIENCE and ADMIN_JWKS_URL.",
      );
    }
    const token = adminToken(c);
    if (!token) throw unauthorized("missing_token", "An admin token is required.");
    const claims = await verified(() =>
      verifyOidcToken(token, trust, {
        cache: c.env.CACHE,
        fetch: deps.fetch,
        now: deps.now,
        ttlSec: config.jwksCacheTtlSec,
      }),
    );
    const identity = adminIdentity(claims);
    if (identity === undefined) {
      throw unauthorized("invalid_claims", "The token names neither an email nor a subject.");
    }
    const admin: AdminCaller = { identity };
    c.set("admin", admin);
    await next();
  };
}
