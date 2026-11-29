/**
 * The tokens of protocol §9 and §8: claim schemas, and typed sign and verify functions.
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import { AuthoritySchema } from "./enums.ts";
import { HashSchema } from "./hash.ts";
import {
  AppSlugSchema,
  OrganisationSubjectSchema,
  PersonSubjectSchema,
  PurposeIdSchema,
  subjectApp,
  SubjectSchema,
} from "./identifiers.ts";
import { verifyWithJwks, type JwksSource } from "./jwks.ts";
import { signJwt, type JwtCheckOptions } from "./jws.ts";
import { withoutReceived } from "./problem.ts";

/** Longest lifetime of app and identity tokens: 5 minutes (protocol §9). */
export const MAX_TOKEN_LIFETIME_SEC = 300;

/** The `typ` header of each kind of token, so that one kind is never accepted as another. */
export const TOKEN_TYPES = {
  app: "consentedge-app+jwt",
  identity: "consentedge-identity+jwt",
  entitlements: "consentedge-entitlements+jwt",
  request: "consentedge-request+jwt",
} as const;

const numericDate = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const jti = v.pipe(v.string(), v.minLength(1), v.maxLength(128));

/**
 * Valibot schema for the claims of the JWT an app server sends to core (protocol §9). `iss` is
 * the app slug; core finds the app's JWKS URL by it. `aud` is core's origin.
 */
export const AppTokenClaimsSchema = v.object({
  iss: AppSlugSchema,
  aud: v.string(),
  exp: numericDate,
  iat: v.exactOptional(numericDate),
  jti: v.exactOptional(jti),
});
/** Claims of the app server JWT. */
export type AppTokenClaims = v.InferOutput<typeof AppTokenClaimsSchema>;

/**
 * Valibot schema for the claims of the identity token an app mints for a user at the user
 * dashboard (protocol §9): `sub` (the actor, a person), `sbj` (the subject), `auth` (authority
 * scopes), `org` (optional organisation), `exp`, `jti`; plus `iss`, the app slug. Person and
 * organisation IDs must belong to the issuing app.
 */
export const IdentityTokenClaimsSchema = v.pipe(
  v.object({
    iss: AppSlugSchema,
    aud: v.exactOptional(v.string()),
    sub: PersonSubjectSchema,
    sbj: SubjectSchema,
    auth: AuthoritySchema,
    org: v.exactOptional(OrganisationSubjectSchema),
    exp: numericDate,
    iat: v.exactOptional(numericDate),
    jti,
  }),
  v.check(
    (claims) =>
      [claims.sub, claims.sbj, claims.org].every((subject) => {
        const app = subject === undefined ? undefined : subjectApp(subject);
        return app === undefined || app === claims.iss;
      }),
    "sub, sbj and org must belong to the issuing app",
  ),
);
/** Claims of the identity token. */
export type IdentityTokenClaims = v.InferOutput<typeof IdentityTokenClaimsSchema>;

/**
 * Valibot schema for the claims of the entitlement token (protocol §8): the decisions of
 * `GET /v1/entitlements` in signed form. `sub` is the subject, `ent` the purposes it is entitled
 * to, `manifest` the published manifest the decisions were made against.
 */
export const EntitlementTokenClaimsSchema = v.object({
  iss: v.string(),
  aud: v.exactOptional(v.string()),
  sub: SubjectSchema,
  org: v.exactOptional(OrganisationSubjectSchema),
  ent: v.array(PurposeIdSchema),
  manifest: v.exactOptional(HashSchema),
  iat: numericDate,
  exp: numericDate,
  jti: v.exactOptional(jti),
});
/** Claims of the entitlement token. */
export type EntitlementTokenClaims = v.InferOutput<typeof EntitlementTokenClaimsSchema>;

/**
 * Valibot schema for the claims of a GitHub Actions OIDC token that core checks (protocol §9).
 * Other claims are kept. These tokens are signed with RS256; verify with
 * `verifyWithJwks(token, keys, { algorithms: ["RS256"], issuer: GITHUB_OIDC_ISSUER, audience })`.
 */
export const CiTokenClaimsSchema = v.looseObject({
  iss: v.string(),
  aud: v.union([v.string(), v.array(v.string())]),
  repository: v.string(),
  ref: v.string(),
  environment: v.exactOptional(v.string()),
  /** GitHub's numeric IDs of the repository and its owner. They survive a rename. */
  repository_id: v.exactOptional(v.string()),
  repository_owner_id: v.exactOptional(v.string()),
  exp: numericDate,
});
/** Claims of a GitHub Actions OIDC token. */
export type CiTokenClaims = v.InferOutput<typeof CiTokenClaimsSchema>;

/** Issuer of GitHub Actions OIDC tokens. */
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";

/** An app's CI trust rule (architecture: `apps` table, "CI trust rules"). */
export interface CiTrustRule {
  /** `owner/name`, compared case-insensitively. */
  repository: string;
  /** The full ref, e.g. `refs/heads/main`. */
  ref: string;
  /** If given, the token's `environment` must equal it. */
  environment?: string;
  /**
   * If given, the token's `repository_id` must equal it. A repository name can be registered
   * again by someone else after a rename or deletion; the ID cannot.
   */
  repositoryId?: string;
  /** If given, the token's `repository_owner_id` must equal it. */
  ownerId?: string;
}

/**
 * True when a CI token comes from the repository a rule names: the name matches, and so do the
 * repository and owner IDs if the rule pins them.
 */
export function matchesCiRepository(claims: CiTokenClaims, rule: CiTrustRule): boolean {
  return (
    claims.repository.toLowerCase() === rule.repository.toLowerCase() &&
    (rule.repositoryId === undefined || claims.repository_id === rule.repositoryId) &&
    (rule.ownerId === undefined || claims.repository_owner_id === rule.ownerId)
  );
}

/** True when a CI token's repository, `ref` and, if the rule names one, `environment` match. */
export function matchesCiTrust(claims: CiTokenClaims, rule: CiTrustRule): boolean {
  return (
    matchesCiRepository(claims, rule) &&
    claims.ref === rule.ref &&
    (rule.environment === undefined || claims.environment === rule.environment)
  );
}

function parseClaimsWith<S extends v.GenericSchema>(schema: S, claims: unknown): v.InferOutput<S> {
  const parsed = v.safeParse(schema, claims);
  if (!parsed.success) {
    const issue = parsed.issues[0];
    // The path and what was expected, never what was received: a claim's value is the sender's
    // data and does not belong in an error that is passed on.
    throw new AuthError(
      "invalid_claims",
      `Invalid claims: ${v.getDotPath(issue) ?? ""} ${withoutReceived(issue.message)}`.replace(
        "  ",
        " ",
      ),
    );
  }
  return parsed.output;
}

/** How a typed token is signed. */
export interface TokenSigner {
  /** Ed25519 private key. */
  privateKey: CryptoKey;
  /** The key's `kid` in the signer's JWKS. */
  kid: string;
}

/** Signs the JWT an app server sends to core (protocol §9). Validates the claims first. */
export async function signAppToken(claims: AppTokenClaims, signer: TokenSigner): Promise<string> {
  const valid = parseClaimsWith(AppTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.app });
}

/**
 * Verifies the JWT an app server sent to core (protocol §9): signature against the app's keys,
 * type, `exp` at most 5 minutes ahead, and `aud` if `options.audience` is given.
 */
export async function verifyAppToken(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<AppTokenClaims> {
  const { claims } = await verifyWithJwks(token, keys, {
    maxLifetimeSec: MAX_TOKEN_LIFETIME_SEC,
    ...options,
    typ: TOKEN_TYPES.app,
  });
  return parseClaimsWith(AppTokenClaimsSchema, claims);
}

/** Signs an identity token (protocol §9). Validates the claims first. */
export async function signIdentityToken(
  claims: IdentityTokenClaims,
  signer: TokenSigner,
): Promise<string> {
  const valid = parseClaimsWith(IdentityTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.identity });
}

/**
 * Verifies an identity token (protocol §9): signature against the app's keys, type, `exp` at most
 * 5 minutes ahead, and the claims. The caller rejects a `jti` it has seen before.
 */
export async function verifyIdentityToken(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<IdentityTokenClaims> {
  const { claims } = await verifyWithJwks(token, keys, {
    maxLifetimeSec: MAX_TOKEN_LIFETIME_SEC,
    ...options,
    typ: TOKEN_TYPES.identity,
  });
  return parseClaimsWith(IdentityTokenClaimsSchema, claims);
}

/** Signs an entitlement token (protocol §8). Validates the claims first. */
export async function signEntitlementToken(
  claims: EntitlementTokenClaims,
  signer: TokenSigner,
): Promise<string> {
  const valid = parseClaimsWith(EntitlementTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.entitlements });
}

/** Verifies an entitlement token (protocol §8) against core's keys. */
export async function verifyEntitlementToken(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<EntitlementTokenClaims> {
  const { claims } = await verifyWithJwks(token, keys, {
    ...options,
    typ: TOKEN_TYPES.entitlements,
  });
  return parseClaimsWith(EntitlementTokenClaimsSchema, claims);
}
