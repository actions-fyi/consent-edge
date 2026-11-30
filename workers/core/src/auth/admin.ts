/**
 * Authentication of the admin API (protocol §10: "Cloudflare Access JWT, or OIDC").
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

const EMAIL = /^[^\s@:]+@[^\s@:]+$/;

/**
 * The identity an admin token asserts, and what kind of claim it comes from: its `email` in lower
 * case, or else its `sub`. An email the identity provider marks as unverified
 * (`email_verified: false`) is not an identity; nor is an `email` claim that is not an address.
 * The kind is kept, so that a subject which happens to read like the privacy contact's address is
 * never taken for it.
 */
export function adminIdentity(claims: Record<string, unknown>): AdminCaller | undefined {
  const { email, sub } = claims;
  if (
    typeof email === "string" &&
    EMAIL.test(email.trim()) &&
    claims["email_verified"] !== false &&
    claims["email_verified"] !== "false"
  ) {
    return { identity: email.trim().toLowerCase(), kind: "email" };
  }
  return typeof sub === "string" && sub !== "" ? { identity: sub, kind: "sub" } : undefined;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses a state-changing request that a page on another site made a browser send. With
 * Cloudflare Access the browser authenticates by a cookie, so the token alone does not show that
 * the dashboard sent the request. A browser names where a request comes from (`Sec-Fetch-Site`,
 * `Origin`): it must be core's own origin. A body must be JSON, which a cross-site form cannot
 * send. Clients that are not browsers send neither header and are not affected.
 */
export function assertSameSite(c: Context<CoreEnv>): void {
  if (SAFE_METHODS.has(c.req.method)) return;
  const site = c.req.header("sec-fetch-site");
  const origin = c.req.header("origin");
  const own = new URL(c.req.url).origin;
  if (
    (site !== undefined && site !== "same-origin") ||
    (origin !== undefined && origin !== own && origin !== c.var.config.origin)
  ) {
    throw forbidden("cross_site_request", "The request does not come from the admin dashboard.");
  }
  const length = Number(c.req.header("content-length") ?? "0");
  const type = c.req.header("content-type");
  const json = type !== undefined && /^application\/json\s*(;|$)/i.test(type);
  if ((length > 0 || type !== undefined) && !json) {
    throw new HttpProblem("invalid_request", {
      status: 415,
      detail: "The body must be application/json.",
    });
  }
}

/**
 * Requires a valid admin token, from the `Cf-Access-Jwt-Assertion` header or as a bearer token,
 * and sets `c.var.admin`. Answers:
 *
 * - 404 when `ADMIN_HOSTNAME` is set and the request came in on another hostname;
 * - 403 `cross_site_request` for a state-changing request from another site ({@link
 *   assertSameSite});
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
    assertSameSite(c);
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
    const admin = adminIdentity(claims);
    if (admin === undefined) {
      throw unauthorized(
        "invalid_claims",
        "The token names neither a verified email nor a subject.",
      );
    }
    c.set("admin", admin);
    await next();
  };
}
