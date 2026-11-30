/**
 * The tokens of protocol §10 and §12: claim schemas, and typed sign and verify functions.
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import { base64UrlEncode } from "./base64url.ts";
import { ConsentStateSchema, type ConsentState } from "./consent.ts";
import { AuthorityScopeSchema, AuthoritySchema } from "./enums.ts";
import { VISITOR_COOKIE_MAX_AGE_SEC } from "./gate.ts";
import {
  AppSlugSchema,
  DeviceSubjectSchema,
  OrganisationSubjectSchema,
  PersonSubjectSchema,
  subjectApp,
  subjectKind,
  SubjectSchema,
  type SubjectId,
} from "./identifiers.ts";
import { verifyWithJwks, type JwksSource } from "./jwks.ts";
import { signJwt, type JwtCheckOptions } from "./jws.ts";
import { withoutReceived } from "./problem.ts";

/** Longest lifetime of app and identity tokens: 5 minutes (protocol §10). */
export const MAX_TOKEN_LIFETIME_SEC = 300;

/** The `typ` header of each kind of token, so that one kind is never accepted as another. */
export const TOKEN_TYPES = {
  app: "consentedge-app+jwt",
  identity: "consentedge-identity+jwt",
  gate: "consentedge-gate+jwt",
  assertion: "consentedge-assertion+jwt",
  consent: "consentedge-consent+jwt",
  visitor: "consentedge-visitor+jwt",
  request: "consentedge-request+jwt",
} as const;

const numericDate = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const jti = v.pipe(v.string(), v.minLength(1), v.maxLength(128));

/**
 * Valibot schema for the claims of the JWT an app server sends to core (protocol §10). `iss` is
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
 * Valibot schema for the claims of the JWT a middleware sends to core (protocol §10): the same
 * claims as the app token. `iss` is the slug of the app the middleware stands in front of; core
 * verifies against the middleware's key set for that app.
 */
export const GateTokenClaimsSchema = AppTokenClaimsSchema;
/** Claims of the middleware JWT. */
export type GateTokenClaims = v.InferOutput<typeof GateTokenClaimsSchema>;

function ownSubjects(claims: { iss: string; sub: string; sbj: string }): boolean {
  return [claims.sub, claims.sbj].every((subject) => {
    const app = subjectApp(subject);
    return app === undefined || app === claims.iss;
  });
}

/**
 * Valibot schema for the claims of the identity token an app mints for a user at the user
 * dashboard (protocol §10): `sub` (the actor, a person), `sbj` (the party), `auth` (authority
 * scopes), `exp`, `jti`; plus `iss`, the app slug. Both IDs must belong to the issuing app.
 */
export const IdentityTokenClaimsSchema = v.pipe(
  v.object({
    iss: AppSlugSchema,
    aud: v.exactOptional(v.string()),
    sub: PersonSubjectSchema,
    sbj: SubjectSchema,
    auth: AuthoritySchema,
    exp: numericDate,
    iat: v.exactOptional(numericDate),
    jti,
  }),
  v.check((claims) => ownSubjects(claims), "sub and sbj must belong to the issuing app"),
);
/** Claims of the identity token. */
export type IdentityTokenClaims = v.InferOutput<typeof IdentityTokenClaimsSchema>;

/**
 * Valibot schema for the claims of an identity assertion (protocol §12): what an app tells the
 * middleware about the party of a request. `sbj` is the party, a person or an organisation of
 * the issuing app; `sub` is the person acting. For a person party the two are equal. `auth`
 * lists what the actor may do for the party and may be empty: a member who is not an authorised
 * representative is checked against the organisation's consent and can change nothing.
 */
export const IdentityAssertionClaimsSchema = v.pipe(
  v.object({
    iss: AppSlugSchema,
    aud: v.exactOptional(v.string()),
    sub: PersonSubjectSchema,
    sbj: v.union([PersonSubjectSchema, OrganisationSubjectSchema]),
    auth: v.pipe(
      v.array(AuthorityScopeSchema),
      v.check((scopes) => new Set(scopes).size === scopes.length, "Scopes must be distinct"),
    ),
    exp: numericDate,
    iat: v.exactOptional(numericDate),
    jti: v.exactOptional(jti),
  }),
  v.check((claims) => ownSubjects(claims), "sub and sbj must belong to the issuing app"),
  v.check(
    (claims) => subjectKind(claims.sbj) !== "person" || claims.sbj === claims.sub,
    "A person party acts for itself",
  ),
);
/** Claims of an identity assertion. */
export type IdentityAssertionClaims = v.InferOutput<typeof IdentityAssertionClaimsSchema>;

/** True when the assertion's actor may consent and withdraw for its party (protocol §12). */
export function mayConsent(claims: Pick<IdentityAssertionClaims, "auth">): boolean {
  return claims.auth.includes("consent.manage");
}

/**
 * Valibot schema for the answer of an app's identity path (protocol §12): the assertion for the
 * cookies the middleware forwarded, or `null` when they name nobody.
 */
export const IdentityResponseSchema = v.object({ assertion: v.nullable(v.string()) });
/** The answer of an app's identity path. */
export type IdentityResponse = v.InferOutput<typeof IdentityResponseSchema>;

const stateOfSubject = v.check(
  (claims: { sub: string; st: { subject: string } }) => claims.st.subject === claims.sub,
  "The state must be the one of sub",
);

/**
 * Valibot schema for the claims of the consent token (protocol §12): the party's consent state,
 * signed by the middleware for the app. `iss` is the site's origin, `aud` the app slug, `sub`
 * the party, `st` its state.
 */
export const ConsentTokenClaimsSchema = v.pipe(
  v.object({
    iss: v.string(),
    aud: v.exactOptional(v.string()),
    sub: SubjectSchema,
    st: ConsentStateSchema,
    iat: numericDate,
    exp: numericDate,
    jti: v.exactOptional(jti),
  }),
  stateOfSubject,
);
/** Claims of the consent token. */
export type ConsentTokenClaims = v.InferOutput<typeof ConsentTokenClaimsSchema>;

/**
 * Valibot schema for the payload of the visitor cookie (protocol §12): `sub` is the anonymous
 * visitor (`device:<random ID>`), `st` its consent state with the consent version, `iss` the
 * site's origin.
 */
export const VisitorCookieClaimsSchema = v.pipe(
  v.object({
    iss: v.string(),
    sub: DeviceSubjectSchema,
    st: ConsentStateSchema,
    iat: numericDate,
    exp: numericDate,
  }),
  stateOfSubject,
);
/** Payload of the visitor cookie. */
export type VisitorCookieClaims = v.InferOutput<typeof VisitorCookieClaimsSchema>;

/**
 * A new anonymous visitor: `device:` and 128 random bits in base64url (protocol §12). Nothing
 * about the client goes into it.
 */
export function newVisitorSubject(): SubjectId {
  return `device:${base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)))}`;
}

/** Parses verified claims with a schema; throws {@link AuthError} `invalid_claims`. */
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

/** Signs the JWT an app server sends to core (protocol §10). Validates the claims first. */
export async function signAppToken(claims: AppTokenClaims, signer: TokenSigner): Promise<string> {
  const valid = parseClaimsWith(AppTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.app });
}

/**
 * Verifies the JWT an app server sent to core (protocol §10): signature against the app's keys,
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

/** Signs an identity token (protocol §10). Validates the claims first. */
export async function signIdentityToken(
  claims: IdentityTokenClaims,
  signer: TokenSigner,
): Promise<string> {
  const valid = parseClaimsWith(IdentityTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.identity });
}

/**
 * Verifies an identity token (protocol §10): signature against the app's keys, type, `exp` at most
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

/** Signs the JWT a middleware sends to core (protocol §10). Validates the claims first. */
export async function signGateToken(claims: GateTokenClaims, signer: TokenSigner): Promise<string> {
  const valid = parseClaimsWith(GateTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.gate });
}

/**
 * Verifies the JWT a middleware sent to core (protocol §10): signature against the middleware's
 * keys, type, `exp` at most 5 minutes ahead, and `aud` if `options.audience` is given.
 */
export async function verifyGateToken(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<GateTokenClaims> {
  const { claims } = await verifyWithJwks(token, keys, {
    maxLifetimeSec: MAX_TOKEN_LIFETIME_SEC,
    ...options,
    typ: TOKEN_TYPES.gate,
  });
  return parseClaimsWith(GateTokenClaimsSchema, claims);
}

/** Signs an identity assertion (protocol §12). Validates the claims first. */
export async function signIdentityAssertion(
  claims: IdentityAssertionClaims,
  signer: TokenSigner,
): Promise<string> {
  const valid = parseClaimsWith(IdentityAssertionClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.assertion });
}

/**
 * Verifies an identity assertion (protocol §12) against the app's keys: signature, type, `exp`
 * at most 5 minutes ahead, and the claims. `options.issuer` should be the app slug.
 */
export async function verifyIdentityAssertion(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<IdentityAssertionClaims> {
  const { claims } = await verifyWithJwks(token, keys, {
    maxLifetimeSec: MAX_TOKEN_LIFETIME_SEC,
    ...options,
    typ: TOKEN_TYPES.assertion,
  });
  return parseClaimsWith(IdentityAssertionClaimsSchema, claims);
}

/** Signs a consent token (protocol §12). Validates the claims first. */
export async function signConsentToken(
  claims: ConsentTokenClaims,
  signer: TokenSigner,
): Promise<string> {
  const valid = parseClaimsWith(ConsentTokenClaimsSchema, claims);
  return signJwt(valid, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.consent });
}

/**
 * Verifies a consent token (protocol §12) against the middleware's keys: signature, type, `exp`
 * at most 5 minutes ahead, and the claims. `options.issuer` should be the site's origin and
 * `options.audience` the app slug.
 */
export async function verifyConsentToken(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<ConsentTokenClaims> {
  const { claims } = await verifyWithJwks(token, keys, {
    maxLifetimeSec: MAX_TOKEN_LIFETIME_SEC,
    ...options,
    typ: TOKEN_TYPES.consent,
  });
  return parseClaimsWith(ConsentTokenClaimsSchema, claims);
}

/** Options of {@link signVisitorCookie}. */
export interface VisitorCookieOptions extends TokenSigner {
  /** The site's origin, e.g. `https://www.example`. */
  issuer: string;
  /** The current time. Defaults to now. */
  now?: Date | number;
}

/**
 * Signs the value of the visitor cookie (protocol §12): a JWT with the visitor's consent state.
 * `exp` is 180 days ahead, like the cookie's `Max-Age`.
 */
export async function signVisitorCookie(
  state: ConsentState,
  options: VisitorCookieOptions,
): Promise<string> {
  const iat = Math.floor(new Date(options.now ?? Date.now()).getTime() / 1000);
  const valid = parseClaimsWith(VisitorCookieClaimsSchema, {
    iss: options.issuer,
    sub: state.subject,
    st: state,
    iat,
    exp: iat + VISITOR_COOKIE_MAX_AGE_SEC,
  });
  return signJwt(valid, options.privateKey, { kid: options.kid, typ: TOKEN_TYPES.visitor });
}

/** A verified visitor cookie. */
export interface VerifiedVisitorCookie {
  claims: VisitorCookieClaims;
  /**
   * The `kid` of the key that signed the cookie. When it is not the middleware's current key,
   * the middleware signs the cookie again with the current one on the same response.
   */
  kid: string | undefined;
}

/**
 * Verifies the value of the visitor cookie (protocol §12) against the middleware's own key set,
 * which lists the current key and the retired ones still accepted. `options.issuer` should be the
 * site's origin. Throws {@link AuthError}; the middleware then treats the visitor as new.
 */
export async function verifyVisitorCookie(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<VerifiedVisitorCookie> {
  const { header, claims } = await verifyWithJwks(token, keys, {
    ...options,
    typ: TOKEN_TYPES.visitor,
  });
  return { claims: parseClaimsWith(VisitorCookieClaimsSchema, claims), kid: header.kid };
}
