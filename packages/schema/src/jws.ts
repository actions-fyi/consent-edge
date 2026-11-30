/**
 * JWS compact serialisation and JWT with EdDSA (Ed25519) on WebCrypto (protocol §1, §10;
 * RFC 7515, RFC 7519, RFC 8037).
 */
import { AuthError } from "./auth-error.ts";
import { base64UrlDecode, base64UrlEncode } from "./base64url.ts";
import { verifyParams, type JwsAlgorithm } from "./jwk.ts";

/** The protected header of a JWS. */
export interface JwsHeader {
  alg: string;
  kid?: string;
  typ?: string;
  [member: string]: unknown;
}

/** The parts of a compact JWS, decoded but not verified. */
export interface DecodedJws {
  header: JwsHeader;
  payload: Uint8Array;
  /** The bytes the signature is over: `<header>.<payload>` as ASCII. */
  signingInput: Uint8Array;
  signature: Uint8Array;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

function buffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes as Uint8Array<ArrayBuffer>;
}

/**
 * Signs a payload as a compact JWS with `alg: EdDSA` (protocol §1). The key is an Ed25519 private
 * key. `kid` names the key in the signer's JWKS; `typ` the kind of token.
 */
export async function signJws(
  payload: Uint8Array | string,
  privateKey: CryptoKey,
  header: { kid?: string; typ?: string } = {},
): Promise<string> {
  const protectedHeader: JwsHeader = { alg: "EdDSA", ...header };
  const signingInput = `${base64UrlEncode(JSON.stringify(protectedHeader))}.${base64UrlEncode(payload)}`;
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    privateKey,
    buffer(encoder.encode(signingInput)),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** Splits and decodes a compact JWS without verifying it. Throws {@link AuthError} `malformed`. */
export function decodeJws(token: string): DecodedJws {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("malformed", "Not a compact JWS");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  try {
    const header: unknown = JSON.parse(decoder.decode(base64UrlDecode(headerPart)));
    if (
      typeof header !== "object" ||
      header === null ||
      Array.isArray(header) ||
      typeof (header as JwsHeader).alg !== "string"
    ) {
      throw new TypeError("Header is not an object with alg");
    }
    return {
      header: header as JwsHeader,
      payload: base64UrlDecode(payloadPart),
      signingInput: encoder.encode(`${headerPart}.${payloadPart}`),
      signature: base64UrlDecode(signaturePart),
    };
  } catch (cause) {
    throw new AuthError("malformed", "Not a compact JWS", { cause });
  }
}

/** Options of {@link verifyJws}. */
export interface JwsVerifyOptions {
  /** Accepted algorithms. Defaults to `["EdDSA"]`. */
  algorithms?: readonly JwsAlgorithm[];
}

/**
 * Verifies a compact JWS against one public key and returns its header and payload. Throws
 * {@link AuthError}: `malformed`, `unsupported_algorithm` (the header's `alg` is not accepted, or
 * does not fit the key) or `bad_signature`.
 */
export async function verifyJws(
  token: string,
  publicKey: CryptoKey,
  options: JwsVerifyOptions = {},
): Promise<{ header: JwsHeader; payload: Uint8Array }> {
  const decoded = decodeJws(token);
  const algorithm = acceptedAlgorithm(decoded.header, options.algorithms);
  if (!(await verifyDecoded(decoded, algorithm, publicKey))) {
    throw new AuthError("bad_signature", "Signature does not verify");
  }
  return { header: decoded.header, payload: decoded.payload };
}

/** The header's algorithm if it is accepted; throws {@link AuthError} otherwise. */
export function acceptedAlgorithm(
  header: JwsHeader,
  algorithms: readonly JwsAlgorithm[] = ["EdDSA"],
): JwsAlgorithm {
  const algorithm = algorithms.find((candidate) => candidate === header.alg);
  if (!algorithm) throw new AuthError("unsupported_algorithm", "Algorithm is not accepted");
  return algorithm;
}

/** Checks a decoded JWS's signature. False if it does not verify or the key does not fit. */
export async function verifyDecoded(
  decoded: DecodedJws,
  algorithm: JwsAlgorithm,
  publicKey: CryptoKey,
): Promise<boolean> {
  const params = verifyParams(algorithm);
  if (publicKey.algorithm.name !== params.name) return false;
  try {
    return await crypto.subtle.verify(
      params,
      publicKey,
      buffer(decoded.signature),
      buffer(decoded.signingInput),
    );
  } catch {
    return false;
  }
}

/** Options for checking the registered claims of a JWT. */
export interface JwtCheckOptions {
  /** The current time. Defaults to now. */
  now?: Date | number;
  /** Allowed clock difference in seconds. Defaults to 30. */
  clockToleranceSec?: number;
  /** If given, `exp` may be at most this many seconds ahead (protocol §10: "at most 5 minutes"). */
  maxLifetimeSec?: number;
  /** If given, the header's `typ` must equal it. */
  typ?: string;
  /** If given, `iss` must equal it. */
  issuer?: string;
  /** If given, `aud` must equal it or, if `aud` is a list, contain it. */
  audience?: string;
}

/** Options of {@link verifyJwt}. */
export interface JwtVerifyOptions extends JwtCheckOptions, JwsVerifyOptions {}

/** Signs a claims object as a JWT with `alg: EdDSA` (protocol §10). */
export async function signJwt(
  claims: Record<string, unknown>,
  privateKey: CryptoKey,
  header: { kid?: string; typ?: string } = {},
): Promise<string> {
  return signJws(JSON.stringify(claims), privateKey, { typ: "JWT", ...header });
}

/** Parses a verified JWS payload as a JWT claims object. Throws {@link AuthError} `malformed`. */
export function parseClaims(payload: Uint8Array): Record<string, unknown> {
  try {
    const claims: unknown = JSON.parse(decoder.decode(payload));
    if (typeof claims === "object" && claims !== null && !Array.isArray(claims)) {
      return claims as Record<string, unknown>;
    }
  } catch {
    // Reported below.
  }
  throw new AuthError("malformed", "Payload is not a JSON object");
}

/**
 * Checks the header's `typ` and the claims `exp` (required), `nbf`, `iss` and `aud` of a JWT whose
 * signature is already verified. Throws {@link AuthError}: `wrong_type`, `invalid_claims`,
 * `expired`, `lifetime_too_long`, `not_yet_valid`, `wrong_issuer`, `wrong_audience`.
 */
export function checkJwt(
  header: JwsHeader,
  claims: Record<string, unknown>,
  options: JwtCheckOptions = {},
): void {
  const now = Math.floor(new Date(options.now ?? Date.now()).getTime() / 1000);
  const tolerance = options.clockToleranceSec ?? 30;
  if (options.typ !== undefined && header.typ !== options.typ) {
    throw new AuthError("wrong_type", `Expected a token of type ${options.typ}`);
  }
  const { exp, nbf, iss, aud } = claims;
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    throw new AuthError("invalid_claims", "exp is required");
  }
  if (exp <= now - tolerance) throw new AuthError("expired", "Token has expired");
  if (options.maxLifetimeSec !== undefined && exp > now + options.maxLifetimeSec + tolerance) {
    throw new AuthError(
      "lifetime_too_long",
      `exp is more than ${options.maxLifetimeSec} seconds ahead`,
    );
  }
  if (nbf !== undefined && (typeof nbf !== "number" || nbf > now + tolerance)) {
    throw new AuthError("not_yet_valid", "Token is not valid yet");
  }
  if (options.issuer !== undefined && iss !== options.issuer) {
    throw new AuthError("wrong_issuer", "Unexpected issuer");
  }
  if (options.audience !== undefined) {
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(options.audience)) {
      throw new AuthError("wrong_audience", "Unexpected audience");
    }
  }
}

/**
 * Verifies a JWT against one public key: signature, then `typ`, `exp`, `nbf`, `iss` and `aud`
 * ({@link checkJwt}). Returns the header and the claims. Throws {@link AuthError}.
 */
export async function verifyJwt(
  token: string,
  publicKey: CryptoKey,
  options: JwtVerifyOptions = {},
): Promise<{ header: JwsHeader; claims: Record<string, unknown> }> {
  const { header, payload } = await verifyJws(token, publicKey, options);
  const claims = parseClaims(payload);
  checkJwt(header, claims, options);
  return { header, claims };
}
