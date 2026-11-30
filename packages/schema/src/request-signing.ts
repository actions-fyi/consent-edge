/**
 * Request signing for calls from core to the app: webhooks, `/export`, `/erase`, `/requests/{id}`
 * (protocol §10: "Request signed by core; the app verifies against core's JWKS").
 *
 * The signature is a JWT in the `Consentedge-Signature` header that binds method, URL and body.
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import { hashString, HashSchema } from "./hash.ts";
import { verifyWithJwks, type JwksSource } from "./jwks.ts";
import { signJwt, type JwtCheckOptions } from "./jws.ts";
import { TOKEN_TYPES, type TokenSigner } from "./tokens.ts";

/** Default lifetime of a request signature, in seconds. */
export const REQUEST_SIGNATURE_TTL_SEC = 60;

/**
 * Valibot schema for the claims of a request signature: `iss` (core's origin), `aud` (the app
 * slug), `htm` (HTTP method, upper case), `htu` (the full request URL), `bh` (hash of the body
 * bytes; of the empty string for no body), `iat`, `exp`, `jti`.
 */
export const RequestSignatureClaimsSchema = v.object({
  iss: v.string(),
  aud: v.exactOptional(v.string()),
  htm: v.pipe(v.string(), v.regex(/^[A-Z]+$/)),
  htu: v.pipe(v.string(), v.url()),
  bh: HashSchema,
  iat: v.pipe(v.number(), v.safeInteger()),
  exp: v.pipe(v.number(), v.safeInteger()),
  jti: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
});
/** Claims of a request signature. */
export type RequestSignatureClaims = v.InferOutput<typeof RequestSignatureClaimsSchema>;

/** The request a signature binds. */
export interface SignableRequest {
  method: string;
  url: string;
  /** The exact body bytes, or the body as a string (hashed as UTF-8). Absent for no body. */
  body?: Uint8Array | string | null | undefined;
}

/** Options of {@link signRequest}. */
export interface SignRequestOptions extends TokenSigner {
  /** Core's origin, e.g. `https://consent.example`. */
  issuer: string;
  /** The app slug the request is for. */
  audience?: string;
  /** The current time. Defaults to now. */
  now?: Date | number;
  /** Lifetime in seconds. Defaults to {@link REQUEST_SIGNATURE_TTL_SEC}. */
  ttlSec?: number;
  /** Unique ID. Defaults to a random UUID. */
  jti?: string;
}

/**
 * Signs a request from core to the app (protocol §10). Returns the value of the
 * `Consentedge-Signature` header.
 */
export async function signRequest(
  request: SignableRequest,
  options: SignRequestOptions,
): Promise<string> {
  const iat = Math.floor(new Date(options.now ?? Date.now()).getTime() / 1000);
  const claims: RequestSignatureClaims = {
    iss: options.issuer,
    ...(options.audience === undefined ? {} : { aud: options.audience }),
    htm: request.method.toUpperCase(),
    htu: new URL(request.url).href,
    bh: await hashString(request.body ?? ""),
    iat,
    exp: iat + (options.ttlSec ?? REQUEST_SIGNATURE_TTL_SEC),
    jti: options.jti ?? crypto.randomUUID(),
  };
  return signJwt(claims, options.privateKey, { kid: options.kid, typ: TOKEN_TYPES.request });
}

/**
 * Verifies the signature of a request core sent to the app (protocol §10): the JWT against core's
 * keys, its type and times, and that method, URL and body are the signed ones. `options.issuer`
 * and `options.audience` should be given. The caller rejects a `jti` it has seen before. Throws
 * {@link AuthError}; `request_mismatch` when the request is not the signed one.
 */
export async function verifySignedRequest(
  request: SignableRequest & { signature: string | null | undefined },
  keys: JwksSource,
  options: JwtCheckOptions = {},
): Promise<RequestSignatureClaims> {
  if (!request.signature) throw new AuthError("malformed", "The request has no signature");
  const { claims: raw } = await verifyWithJwks(request.signature, keys, {
    maxLifetimeSec: 300,
    ...options,
    typ: TOKEN_TYPES.request,
  });
  const parsed = v.safeParse(RequestSignatureClaimsSchema, raw);
  if (!parsed.success) throw new AuthError("invalid_claims", "Invalid signature claims");
  const claims = parsed.output;
  let url: string;
  try {
    url = new URL(request.url).href;
  } catch (cause) {
    throw new AuthError("request_mismatch", "The request URL is not absolute", { cause });
  }
  if (
    claims.htm !== request.method.toUpperCase() ||
    claims.htu !== url ||
    claims.bh !== (await hashString(request.body ?? ""))
  ) {
    throw new AuthError("request_mismatch", "The request is not the one that was signed");
  }
  return claims;
}
