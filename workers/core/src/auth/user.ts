/**
 * Authentication of users at the user dashboard (protocol §9: "Identity token minted by the app:
 * `sub`, `sbj`, `auth`, `org`, `exp` at most 5 minutes, `jti`").
 *
 * An identity token is accepted once: its `jti` is remembered until it expires. Because a
 * dashboard makes more than one request, core exchanges the identity token for a session token it
 * signs itself, with the same claims and a lifetime of its own; the API takes the session token.
 */
import {
  IdentityTokenClaimsSchema,
  isAppSlug,
  signJwt,
  toTimestamp,
  unverifiedIssuer,
  verifyIdentityToken,
  verifyWithJwks,
} from "@consentedge/schema";
import type { AuthorityScope, IdentityTokenClaims } from "@consentedge/schema";
import type { Context, MiddlewareHandler } from "hono";
import * as v from "valibot";
import type { CoreEnv, UserCaller } from "../env.ts";
import { bearerToken, withAppKeys } from "./app-token.ts";
import { forbidden, unauthorized, verified } from "./refusal.ts";
import { publicKeys, signingKey } from "./signing-key.ts";

/** The `typ` of the session token core issues. Core is its only issuer and its only reader. */
export const SESSION_TOKEN_TYPE = "consentedge-session+jwt";

/** How long after its expiry a token ID is kept, to cover the clock tolerance of verification. */
const REPLAY_MARGIN_SEC = 60;

/** A session core issued: for how long, and the token to send as `Authorization: Bearer`. */
export interface IssuedSession {
  token: string;
  expiresAt: string;
  claims: IdentityTokenClaims;
}

/**
 * Verifies an identity token against the issuing app's keys, refuses it if its `jti` was used
 * before, and issues a session token. Answers 401 with a `code`: `replayed` for a second use.
 */
export async function openSession(c: Context<CoreEnv>, token: string): Promise<IssuedSession> {
  const { config, deps, store } = c.var;
  const issuer = unverifiedIssuer(token);
  if (!issuer || !isAppSlug(issuer)) {
    throw unauthorized("malformed", "The token does not name an app.");
  }
  const app = await store.getApp(issuer);
  if (!app) throw unauthorized("unknown_app", "The token's issuer is not a registered app.");
  const claims = await verified(() =>
    withAppKeys(c, app, (keys) =>
      verifyIdentityToken(token, keys, { issuer: app.id, now: deps.now() }),
    ),
  );
  // The token must be minted for this core. One without an audience would open a session at
  // every deployment that knows the app's keys, staging and production alike.
  if (claims.aud !== config.origin) {
    throw unauthorized("wrong_audience", "The token is not for this deployment.");
  }
  const fresh = await store.rememberToken(
    `${app.id}:${claims.jti}`,
    toTimestamp((claims.exp + REPLAY_MARGIN_SEC) * 1000),
  );
  if (!fresh) throw unauthorized("replayed", "The identity token was used before.");

  const iat = Math.floor(deps.now() / 1000);
  const exp = iat + config.userSessionTtlSec;
  const session: IdentityTokenClaims = {
    iss: claims.iss,
    sub: claims.sub,
    sbj: claims.sbj,
    auth: claims.auth,
    ...(claims.org === undefined ? {} : { org: claims.org }),
    exp,
    iat,
    jti: crypto.randomUUID(),
  };
  const key = await signingKey(c.env);
  const signed = await signJwt({ ...session, iss: config.origin, app: app.id }, key.privateKey, {
    kid: key.kid,
    typ: SESSION_TOKEN_TYPE,
  });
  return { token: signed, expiresAt: toTimestamp(exp * 1000), claims: session };
}

/**
 * Requires a session token from {@link openSession} and sets `c.var.user`. The session carries
 * what the app asserted: actor, subject, authority and organisation. Core does not verify
 * memberships (protocol §9).
 */
export function requireUser(): MiddlewareHandler<CoreEnv> {
  return async (c, next) => {
    const { config, deps, store } = c.var;
    const token = bearerToken(c);
    if (!token) throw unauthorized("missing_token", "A session token is required.");
    const { claims: raw } = await verified(async () =>
      verifyWithJwks(
        token,
        { keys: await publicKeys(c.env) },
        { typ: SESSION_TOKEN_TYPE, issuer: config.origin, now: deps.now() },
      ),
    );
    const slug = raw["app"];
    const claims = v.safeParse(IdentityTokenClaimsSchema, { ...raw, app: undefined, iss: slug });
    const app = typeof slug === "string" && claims.success ? await store.getApp(slug) : null;
    if (!claims.success || !app) throw unauthorized("invalid_claims", "The session is not valid.");
    const user: UserCaller = { app, claims: claims.output };
    c.set("user", user);
    await next();
  };
}

/** Answers 403 `missing_authority` unless the session holds the scope (glossary: Authority). */
export function requireAuthority(user: UserCaller, scope: AuthorityScope): void {
  if (!user.claims.auth.includes(scope)) {
    throw forbidden("missing_authority", `The authority ${scope} is required.`);
  }
}
