/**
 * The tokens of protocol §10 and §12: claim schemas, and typed sign and verify functions.
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import { base64UrlEncode } from "./base64url.ts";
import { ConsentStateSchema, type ConsentState } from "./consent.ts";
import { AuthorityScopeSchema, AuthoritySchema } from "./enums.ts";
import { eventId, type EventInput, type EventRecord, type StoredEvent } from "./events.ts";
import { PARTY_COOKIE_MAX_AGE_SEC } from "./gate.ts";
import { HashSchema } from "./hash.ts";
import {
  AppSlugSchema,
  DeclarationIdListSchema,
  DeviceSubjectSchema,
  OrganisationSubjectSchema,
  PersonSubjectSchema,
  subjectApp,
  subjectKind,
  SubjectSchema,
  type SubjectId,
} from "./identifiers.ts";
import { JurisdictionSchema } from "./jurisdiction.ts";
import { verifyJwsWithJwks, verifyWithJwks, type JwksSource } from "./jwks.ts";
import { parseClaims, signJws, signJwt, type JwtCheckOptions } from "./jws.ts";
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
  party: "consentedge-party+jwt",
  page: "consentedge-page+jwt",
  receipt: "consentedge-receipt+jws",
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
    /** The origin of the site the assertion is for. The middleware accepts no other. */
    aud: v.string(),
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

function stateOfSubject(claims: { sub: string; st: { subject: string } }): boolean {
  return claims.st.subject === claims.sub;
}
const STATE_OF_SUBJECT_MESSAGE = "The state must be the one of sub";

/**
 * Valibot schema for the claims of the consent token (protocol §12): what the middleware tells
 * the app about the party of a request. `iss` is the site's origin, `aud` the app slug, `sub` the
 * party, `st` its consent state, `jur` its jurisdiction, `ent` the declarations it is entitled to
 * for this request (sorted), `gpc` whether the request carried the Global Privacy Control signal.
 */
export const ConsentTokenClaimsSchema = v.pipe(
  v.object({
    iss: v.string(),
    aud: v.exactOptional(v.string()),
    sub: SubjectSchema,
    st: ConsentStateSchema,
    jur: JurisdictionSchema,
    ent: DeclarationIdListSchema,
    gpc: v.boolean(),
    iat: numericDate,
    exp: numericDate,
    jti: v.exactOptional(jti),
  }),
  v.check((claims) => stateOfSubject(claims), STATE_OF_SUBJECT_MESSAGE),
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
  v.check((claims) => stateOfSubject(claims), STATE_OF_SUBJECT_MESSAGE),
);
/** Payload of the visitor cookie. */
export type VisitorCookieClaims = v.InferOutput<typeof VisitorCookieClaimsSchema>;

/**
 * Valibot schema for the payload of the party cookie (protocol §12): the consent state of the
 * signed-in party, a person or an organisation, as the middleware last had it from core.
 */
export const PartyCookieClaimsSchema = v.pipe(
  v.object({
    iss: v.string(),
    sub: v.union([PersonSubjectSchema, OrganisationSubjectSchema]),
    st: ConsentStateSchema,
    iat: numericDate,
    exp: numericDate,
  }),
  v.check((claims) => stateOfSubject(claims), STATE_OF_SUBJECT_MESSAGE),
);
/** Payload of the party cookie. */
export type PartyCookieClaims = v.InferOutput<typeof PartyCookieClaimsSchema>;

/**
 * A new anonymous visitor: `device:` and 128 random bits in base64url (protocol §12). Nothing
 * about the client goes into it.
 */
export function newVisitorSubject(): SubjectId {
  return `device:${base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)))}`;
}

/** Parses verified claims with a schema; throws {@link AuthError} `invalid_claims`. */
function parseClaimsWith<S extends v.GenericSchema<unknown, Record<string, unknown>>>(
  schema: S,
  claims: unknown,
): v.InferOutput<S> {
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
 * `exp` is `maxAge` seconds ahead, like the cookie's `Max-Age` (`visitorCookieMaxAge`): the
 * site's validity, counted from the visitor's last answer. Throws a `RangeError` when `maxAge`
 * is not a whole number above 0.
 */
export async function signVisitorCookie(
  state: ConsentState,
  options: VisitorCookieOptions & { maxAge: number },
): Promise<string> {
  if (!Number.isSafeInteger(options.maxAge) || options.maxAge <= 0) {
    throw new RangeError("The lifetime of the visitor cookie is a whole number of seconds above 0");
  }
  const iat = Math.floor(new Date(options.now ?? Date.now()).getTime() / 1000);
  const valid = parseClaimsWith(VisitorCookieClaimsSchema, {
    iss: options.issuer,
    sub: state.subject,
    st: state,
    iat,
    exp: iat + options.maxAge,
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

/**
 * Signs the value of the party cookie (protocol §12): a JWT with the signed-in party's consent
 * state. `exp` is one hour ahead, like the cookie's `Max-Age`.
 */
export async function signPartyCookie(
  state: ConsentState,
  options: VisitorCookieOptions,
): Promise<string> {
  const iat = Math.floor(new Date(options.now ?? Date.now()).getTime() / 1000);
  const valid = parseClaimsWith(PartyCookieClaimsSchema, {
    iss: options.issuer,
    sub: state.subject,
    st: state,
    iat,
    exp: iat + PARTY_COOKIE_MAX_AGE_SEC,
  });
  return signJwt(valid, options.privateKey, { kid: options.kid, typ: TOKEN_TYPES.party });
}

/**
 * Verifies the value of the party cookie (protocol §12) against the middleware's own key set.
 * The middleware uses the state only for the party its identity assertion names (`claims.sub`).
 */
export async function verifyPartyCookie(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<{ claims: PartyCookieClaims; kid: string | undefined }> {
  const { header, claims } = await verifyWithJwks(token, keys, {
    ...options,
    typ: TOKEN_TYPES.party,
  });
  return { claims: parseClaimsWith(PartyCookieClaimsSchema, claims), kid: header.kid };
}

/**
 * Valibot schema for the payload of a consent receipt (protocol §7, "Proof of consent"): the
 * middleware's signature over a consent record. `iss` is the site's origin, `iat` the time of
 * signing, `evt` the ID of the record. The ID is the hash of the record, which names the party,
 * the policy version, the root and block hashes, the choices and the hash of the proof: one
 * signature covers them together.
 */
export const ConsentReceiptSchema = v.object({
  iss: v.string(),
  iat: numericDate,
  evt: HashSchema,
});
/** Payload of a consent receipt. */
export type ConsentReceipt = v.InferOutput<typeof ConsentReceiptSchema>;

/**
 * Signs a consent receipt (protocol §7) for a consent record: a compact JWS with the type
 * `consentedge-receipt+jws`. It does not expire: it is kept with the record as evidence.
 */
export async function signConsentReceipt(
  event: EventRecord | EventInput | StoredEvent,
  options: VisitorCookieOptions,
): Promise<string> {
  if (event.type !== "consent") throw new TypeError("A receipt is signed for a consent record");
  const payload: ConsentReceipt = {
    iss: options.issuer,
    iat: Math.floor(new Date(options.now ?? Date.now()).getTime() / 1000),
    evt: await eventId(event),
  };
  return signJws(JSON.stringify(payload), options.privateKey, {
    kid: options.kid,
    typ: TOKEN_TYPES.receipt,
  });
}

/**
 * Verifies a consent receipt (protocol §7) against the middleware's keys: the signature, the
 * type, that `evt` is the ID of the given record, and `iss` if `options.issuer` is given. The
 * caller verifies the proof against the record (`verifyConsentProof`). Throws {@link AuthError};
 * `request_mismatch` when the receipt is for another record.
 */
export async function verifyConsentReceipt(
  receipt: string,
  event: EventRecord | EventInput | StoredEvent,
  keys: JwksSource,
  options: { issuer?: string } = {},
): Promise<ConsentReceipt> {
  const { payload } = await verifyJwsWithJwks(receipt, keys, { typ: TOKEN_TYPES.receipt });
  const claims = parseClaimsWith(ConsentReceiptSchema, parseClaims(payload));
  if (options.issuer !== undefined && claims.iss !== options.issuer) {
    throw new AuthError("wrong_issuer", "The receipt is from another site");
  }
  if (event.type !== "consent" || claims.evt !== (await eventId(event))) {
    throw new AuthError("request_mismatch", "The receipt is for another record");
  }
  return claims;
}

/** How long a page token is good for, in seconds: the longest a consent page may stay open. */
export const PAGE_TOKEN_MAX_AGE_SEC = 60 * 60;

/** How far the clocks of two instances of the middleware may differ, in milliseconds. */
export const PAGE_TOKEN_SKEW_MS = 2000;

/**
 * Valibot schema for the claims of a page token (protocol §12, "The consent page"): the
 * middleware's evidence that it served a page that asks for consent. `srf` is the page
 * (`consent_page` or `merge_prompt`), `ver` and `root` the policy version it showed, `off` the
 * declarations it offered (sorted), `pre` every declaration it presented, required ones included
 * (sorted), `at` the time it was served in milliseconds, `jti` the ID
 * the proof of consent names, and `sub` the party the page was served to, if it had one.
 */
export const PageTokenClaimsSchema = v.object({
  iss: v.string(),
  sub: v.exactOptional(SubjectSchema),
  srf: v.picklist(["consent_page", "merge_prompt"]),
  ver: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  root: v.string(),
  off: DeclarationIdListSchema,
  pre: DeclarationIdListSchema,
  at: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  iat: numericDate,
  exp: numericDate,
  jti: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{16,64}$/)),
});
/** Claims of a page token. */
export type PageTokenClaims = v.InferOutput<typeof PageTokenClaimsSchema>;

/** What a page token is made for. */
export interface PageTokenInput {
  /** The site's origin. */
  issuer: string;
  /** The party the page is served to; absent for a visitor without a cookie. */
  subject?: string | undefined;
  surface: PageTokenClaims["srf"];
  version: number;
  root: string;
  offered: readonly string[];
  /** Every declaration the page presents, required ones included. Defaults to `offered`. */
  presented?: readonly string[] | undefined;
  /** The time the page is served, in milliseconds. */
  now: number;
}

/**
 * Signs a page token (protocol §12): a random `jti`, valid for
 * {@link PAGE_TOKEN_MAX_AGE_SEC}. The middleware makes one for every consent page and merge
 * prompt it serves to a navigation.
 */
export async function signPageToken(input: PageTokenInput, signer: TokenSigner): Promise<string> {
  const iat = Math.floor(input.now / 1000);
  const random = crypto.getRandomValues(new Uint8Array(16));
  const claims = parseClaimsWith(PageTokenClaimsSchema, {
    iss: input.issuer,
    ...(input.subject === undefined ? {} : { sub: input.subject }),
    srf: input.surface,
    ver: input.version,
    root: input.root,
    off: input.offered.toSorted(),
    pre: [...new Set(input.presented ?? input.offered)].toSorted(),
    at: Math.floor(input.now),
    iat,
    exp: iat + PAGE_TOKEN_MAX_AGE_SEC,
    jti: [...random].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
  });
  return signJwt(claims, signer.privateKey, { kid: signer.kid, typ: TOKEN_TYPES.page });
}

/**
 * Verifies a page token against the middleware's own keys (protocol §12): signature, type, `exp`
 * and the claims. `options.issuer` should be the site's origin. That the token is used once,
 * and that the press did not happen before the page was served, is the caller's to check
 * ({@link pagePressedTooEarly}).
 */
export async function verifyPageToken(
  token: string,
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<PageTokenClaims> {
  const { claims } = await verifyWithJwks(token, keys, { ...options, typ: TOKEN_TYPES.page });
  return parseClaimsWith(PageTokenClaimsSchema, claims);
}

/**
 * True when a button cannot have been pressed `pressedAt` milliseconds after the page was shown,
 * because the page was served less than that ago (protocol §12). {@link PAGE_TOKEN_SKEW_MS} is
 * allowed for the clocks.
 */
export function pagePressedTooEarly(
  claims: Pick<PageTokenClaims, "at">,
  pressedAt: number,
  now: number,
): boolean {
  return now - claims.at + PAGE_TOKEN_SKEW_MS < pressedAt;
}
