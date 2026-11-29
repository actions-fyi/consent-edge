/**
 * Authentication of app servers (protocol §9: "JWT signed by the app (EdDSA), `exp` at most 5
 * minutes. Core is configured with the app's JWKS URL").
 */
import { AuthError, isAppSlug, unverifiedIssuer, verifyAppToken } from "@consentedge/schema";
import type { AppTokenClaims, AuthErrorCode, Jwks } from "@consentedge/schema";
import type { Context, MiddlewareHandler } from "hono";
import type { AppCaller, CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import type { AppRecord } from "../store/index.ts";
import { loadJwks } from "./jwks-cache.ts";

/** Why a request was not authenticated; the `code` member of the problem document. */
export type AuthFailure = AuthErrorCode | "missing_token" | "unknown_app";

function unauthorized(code: AuthFailure, detail: string): HttpProblem {
  return new HttpProblem(
    "unauthorized",
    { detail, extensions: { code } },
    { "www-authenticate": 'Bearer realm="consentedge"' },
  );
}

/** The bearer token of the request, or undefined. */
export function bearerToken(c: Context<CoreEnv>): string | undefined {
  const match = /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(c.req.header("authorization") ?? "");
  return match?.[1];
}

/**
 * Runs a verification against an app's key set, cached. If it fails because the set lacks the
 * token's key, the app may have rotated its key since the set was cached: the set is loaded once
 * more and the verification repeated.
 */
export async function withAppKeys<T>(
  c: Context<CoreEnv>,
  app: AppRecord,
  run: (keys: Jwks) => Promise<T>,
): Promise<T> {
  const { deps, config } = c.var;
  const keys = (refresh: boolean) =>
    loadJwks(app.jwksUrl, {
      cache: c.env.CACHE,
      fetch: deps.fetch,
      now: deps.now,
      ttlSec: config.jwksCacheTtlSec,
      refresh,
    });
  try {
    return await run(await keys(false));
  } catch (error) {
    const rotated =
      error instanceof AuthError &&
      (error.code === "unknown_key" || error.code === "bad_signature");
    if (!rotated) throw error;
    return run(await keys(true));
  }
}

function verify(c: Context<CoreEnv>, token: string, app: AppRecord): Promise<AppTokenClaims> {
  const check = { audience: c.var.config.origin, issuer: app.id, now: c.var.deps.now() };
  return withAppKeys(c, app, (keys) => verifyAppToken(token, keys, check));
}

/**
 * Verifies an app token: its `iss` names the app, its `aud` must be core's origin, and it must
 * verify against the app's key set. Answers 401 with a problem document whose `code` says why;
 * the token is never echoed.
 */
export async function verifyAppCaller(c: Context<CoreEnv>, token: string): Promise<AppCaller> {
  const issuer = unverifiedIssuer(token);
  if (!issuer || !isAppSlug(issuer)) {
    throw unauthorized("malformed", "The token does not name an app.");
  }
  const app = await c.var.store.getApp(issuer);
  if (!app) throw unauthorized("unknown_app", "The token's issuer is not a registered app.");
  try {
    return { app, claims: await verify(c, token, app) };
  } catch (error) {
    if (error instanceof AuthError) throw unauthorized(error.code, error.message);
    throw error;
  }
}

/** Requires a valid app token in `Authorization: Bearer …` and sets `c.var.caller`. */
export function requireApp(): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const token = bearerToken(c);
    if (!token) throw unauthorized("missing_token", "An app token is required.");
    c.set("caller", await verifyAppCaller(c, token));
    await next();
  };
}
