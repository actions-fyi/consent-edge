/**
 * Identity tokens for the user dashboard and the app's public key set (protocol §9).
 */
import {
  MAX_TOKEN_LIFETIME_SEC,
  signIdentityToken,
  type AuthorityScope,
  type Ed25519PublicJwk,
  type SubjectId,
} from "@consentedge/schema";
import type { Context } from "./context.ts";
import { ConfigurationError } from "./errors.ts";

/** Whom an identity token is for. */
export interface DashboardTokenInput {
  /** The signed-in person (`sub`). */
  actor: SubjectId;
  /** The subject the dashboard is opened for (`sbj`). Defaults to the actor. */
  subject?: SubjectId;
  /** The scopes the app asserts for the actor on that subject (`auth`). */
  authority: readonly AuthorityScope[];
  /** The organisation the person acts within (`org`). */
  org?: SubjectId;
  /** Lifetime in seconds. Defaults to, and may not exceed, five minutes. */
  ttlSec?: number;
}

/**
 * Mints the identity token with which a user opens the user dashboard (protocol §9): `sub`, `sbj`,
 * `auth`, optional `org`, `exp` at most five minutes ahead, and a fresh `jti`; `iss` is the app
 * and `aud` is core. The app must have authenticated the person and checked the authority itself:
 * core takes both as asserted.
 */
export async function mintDashboardToken(
  ctx: Context,
  input: DashboardTokenInput,
): Promise<string> {
  const ttlSec = input.ttlSec ?? MAX_TOKEN_LIFETIME_SEC;
  if (!(ttlSec > 0) || ttlSec > MAX_TOKEN_LIFETIME_SEC) {
    throw new ConfigurationError(`ttlSec must be between 1 and ${MAX_TOKEN_LIFETIME_SEC}`);
  }
  const { signer } = await ctx.signing();
  const iat = Math.floor(ctx.now() / 1000);
  return signIdentityToken(
    {
      iss: ctx.app,
      aud: ctx.coreIssuer,
      sub: input.actor,
      sbj: input.subject ?? input.actor,
      auth: [...input.authority],
      ...(input.org === undefined ? {} : { org: input.org }),
      iat,
      exp: iat + Math.floor(ttlSec),
      jti: crypto.randomUUID(),
    },
    signer,
  );
}

/**
 * The URL that opens the user dashboard for a person. The token travels in the fragment
 * (`#token=…`), which browsers do not send to servers and which stays out of access logs.
 */
export async function dashboardUrl(ctx: Context, input: DashboardTokenInput): Promise<string> {
  const url = new URL(ctx.dashboardUrl);
  url.hash = `token=${await mintDashboardToken(ctx, input)}`;
  return url.href;
}

/** The app's public key set, as served at `/.well-known/jwks.json` (protocol §1). */
export async function appJwks(ctx: Context): Promise<{ keys: Ed25519PublicJwk[] }> {
  const { publicJwk } = await ctx.signing();
  return { keys: [publicJwk] };
}
