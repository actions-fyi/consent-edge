/**
 * Authentication of CI (protocol §9: "GitHub Actions OIDC token. Core checks `repository`, `ref`,
 * and optionally `environment` against the app's configuration").
 */
import {
  CiTokenClaimsSchema,
  isAppSlug,
  matchesCiRepository,
  matchesCiTrust,
  unverifiedIssuer,
} from "@consentedge/schema";
import type { CiTokenClaims } from "@consentedge/schema";
import type { Context, MiddlewareHandler } from "hono";
import * as v from "valibot";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import type { AppRecord } from "../store/index.ts";
import { bearerToken, verifyAppCaller } from "./app-token.ts";
import { verifyOidcToken } from "./oidc.ts";
import { forbidden, unauthorized, verified } from "./refusal.ts";

async function appOfPath(c: Context<CoreEnv>): Promise<AppRecord> {
  const slug = c.req.param("app") ?? "";
  const app = isAppSlug(slug) ? await c.var.store.getApp(slug) : null;
  // The caller is authenticated by now, so saying that the app is unknown gives nothing away.
  if (!app) throw new HttpProblem("not_found", { detail: "No such app." });
  return app;
}

/**
 * Verifies a CI token and checks it against the trust rules of the app in the path.
 *
 * `access` is what the route does. To `submit`, a rule must match in full: repository, ref and,
 * if the rule names one, environment. To `read` what is published, the repository of a rule is
 * enough: a pull request's check runs on another ref (`refs/pull/…`) than the one that may
 * submit, and has to compare its change with the published manifest.
 */
async function verifyCi(
  c: Context<CoreEnv>,
  token: string,
  access: "submit" | "read",
): Promise<CiTokenClaims> {
  const { deps, config } = c.var;
  const raw = await verified(() =>
    verifyOidcToken(token, config.ci, {
      cache: c.env.CACHE,
      fetch: deps.fetch,
      now: deps.now,
      ttlSec: config.jwksCacheTtlSec,
    }),
  );
  const claims = v.safeParse(CiTokenClaimsSchema, raw);
  if (!claims.success) {
    throw unauthorized("invalid_claims", "The token lacks the claims repository and ref.");
  }
  const app = await appOfPath(c);
  const trusted =
    access === "read"
      ? app.ciTrust.some((rule) => matchesCiRepository(claims.output, rule))
      : app.ciTrust.some((rule) => matchesCiTrust(claims.output, rule));
  if (!trusted) {
    throw forbidden(
      "untrusted_workflow",
      "The token's repository, ref or environment is not trusted for this app.",
    );
  }
  return claims.output;
}

/**
 * Requires a CI token trusted for the app named by the `:app` path parameter. Use on routes that
 * only CI may call.
 */
export function requireCi(): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const token = bearerToken(c);
    if (!token) throw unauthorized("missing_token", "A CI token is required.");
    await verifyCi(c, token, "submit");
    await next();
  };
}

/**
 * Requires either a CI token from a repository trusted for the app in the path, or an app token
 * of that app. Which one a token is follows from its issuer: an app token's issuer is an app
 * slug. Use on routes that read what is published.
 */
export function requireCiOrApp(): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const token = bearerToken(c);
    if (!token) throw unauthorized("missing_token", "A CI token or an app token is required.");
    const issuer = unverifiedIssuer(token);
    if (issuer !== undefined && isAppSlug(issuer)) {
      const caller = await verifyAppCaller(c, token);
      if (caller.app.id !== c.req.param("app")) {
        throw forbidden("foreign_app", "The token belongs to another app.");
      }
    } else {
      await verifyCi(c, token, "read");
    }
    await next();
  };
}
