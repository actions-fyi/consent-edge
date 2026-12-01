/**
 * Authentication of app servers and middlewares (protocol §10): a JWT signed with EdDSA, valid
 * for at most 5 minutes. An app token verifies against the key set at the app's JWKS URL; a gate
 * token against the key set the middleware publishes on its site.
 */
import {
  AuthError,
  decodeJws,
  GATE_WELL_KNOWN,
  isAppSlug,
  TOKEN_TYPES,
  unverifiedIssuer,
  verifyAppToken,
  verifyGateToken,
} from "@consentedge/schema";
import type { AuthErrorCode, Jwks } from "@consentedge/schema";
import type { Context, MiddlewareHandler } from "hono";
import type { AppCaller, CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import type { AppRecord } from "../store/index.ts";
import { isAcceptableJwksUrl, loadJwks } from "./jwks-cache.ts";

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
 * Runs a verification against the key set at an app's JWKS URL, cached. If it fails because the set lacks the
 * token's key, the app may have rotated its key since the set was cached: the set is loaded once
 * more and the verification repeated.
 */
export async function withAppKeys<T>(
  c: Context<CoreEnv>,
  app: Pick<AppRecord, "jwksUrl">,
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

/** The origin of a URL, or null when it is not an acceptable origin for a middleware. */
export function gateOrigin(value: string): string | null {
  if (!isAcceptableJwksUrl(value)) return null;
  const url = new URL(value);
  return url.origin === value.replace(/\/+$/, "") ? url.origin : null;
}

/**
 * Runs a verification against the key set of the middleware in front of an app, cached, with one
 * reload when the set lacks the key (as {@link withAppKeys}). The set is read from the site:
 * `<gate origin>/.well-known/consentedge/gate-jwks.json` (protocol §12). Throws {@link AuthError}
 * `jwks_unavailable` when the app has no middleware origin.
 */
export async function withGateKeys<T>(
  c: Context<CoreEnv>,
  app: AppRecord,
  run: (keys: Jwks) => Promise<T>,
): Promise<T> {
  if (app.gateOrigin === null) {
    throw new AuthError("jwks_unavailable", "The app has no middleware origin.");
  }
  return withAppKeys(c, { ...app, jwksUrl: `${app.gateOrigin}${GATE_WELL_KNOWN.jwks}` }, run);
}

/** Who a route is for. */
export type CallerKind = AppCaller["kind"];

/** The `typ` of an unverified token, to pick the keys it is verified against. */
export function unverifiedType(token: string): string | undefined {
  try {
    const { typ } = decodeJws(token).header;
    return typeof typ === "string" ? typ : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Verifies an app token or a gate token (protocol §10): its `iss` names the app, its `aud` must
 * be core's origin, and it must verify against the app's key set, or, for a gate token, against
 * the key set of the middleware in front of the app. Answers 401 with a problem document whose
 * `code` says why; the token is never echoed.
 */
export async function verifyCaller(c: Context<CoreEnv>, token: string): Promise<AppCaller> {
  const issuer = unverifiedIssuer(token);
  if (!issuer || !isAppSlug(issuer)) {
    throw unauthorized("malformed", "The token does not name an app.");
  }
  const app = await c.var.store.getApp(issuer);
  if (!app) throw unauthorized("unknown_app", "The token's issuer is not a registered app.");
  const check = { audience: c.var.config.origin, issuer: app.id, now: c.var.deps.now() };
  try {
    if (unverifiedType(token) === TOKEN_TYPES.gate) {
      const claims = await withGateKeys(c, app, (keys) => verifyGateToken(token, keys, check));
      return { kind: "gate", app, claims };
    }
    const claims = await withAppKeys(c, app, (keys) => verifyAppToken(token, keys, check));
    return { kind: "app", app, claims };
  } catch (error) {
    if (error instanceof AuthError) throw unauthorized(error.code, error.message);
    throw error;
  }
}

/**
 * Requires a valid token of one of the given kinds in `Authorization: Bearer …` and sets
 * `c.var.caller`. A valid token of another kind answers 403 `wrong_caller`. If the route names
 * an app (`:app`), it must be the caller's: 403 `foreign_app` otherwise.
 */
export function requireCaller(...kinds: CallerKind[]): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const token = bearerToken(c);
    if (!token) throw unauthorized("missing_token", "A token is required.");
    const caller = await verifyCaller(c, token);
    if (!kinds.includes(caller.kind)) {
      throw new HttpProblem("forbidden", {
        detail:
          caller.kind === "app"
            ? "This endpoint is for the middleware."
            : "This endpoint is for the app's server.",
        extensions: { code: "wrong_caller" },
      });
    }
    const named = c.req.param("app");
    if (named !== undefined && named !== caller.app.id) {
      throw new HttpProblem("forbidden", {
        detail: "The token is for another app.",
        extensions: { code: "foreign_app" },
      });
    }
    c.set("caller", caller);
    await next();
  };
}
