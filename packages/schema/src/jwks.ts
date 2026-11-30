/**
 * Verifying tokens against a published key set (protocol §10: "Each party publishes keys at
 * `/.well-known/jwks.json`").
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import {
  importPublicJwk,
  jwkAlgorithm,
  JwksSchema,
  type Jwk,
  type Jwks,
  type JwsAlgorithm,
} from "./jwk.ts";
import {
  acceptedAlgorithm,
  checkJwt,
  decodeJws,
  parseClaims,
  verifyDecoded,
  type JwsHeader,
  type JwtVerifyOptions,
} from "./jws.ts";

/** Where the verification keys come from: a key set, or a function that loads one. */
export type JwksSource = Jwks | (() => Promise<Jwks>);

/** The minimal `fetch` this package needs; pass the platform's or a service binding's. */
export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** The body as text. When present it is used, so that the size can be bounded before parsing. */
  text?(): Promise<string>;
}>;

/** Largest key set document that is read, in characters. */
export const MAX_JWKS_LENGTH = 65_536;
/** Most keys a key set may hold. */
export const MAX_JWKS_KEYS = 32;

/** The public members of a key that verification uses; everything else is dropped. */
function publicMembers(jwk: Jwk): Jwk {
  const { kty, kid, alg, use, crv, x, n, e } = jwk;
  const kept: Record<string, string> = { kty };
  for (const [name, value] of Object.entries({ kid, alg, use, crv, x, n, e })) {
    if (value !== undefined) kept[name] = value;
  }
  return kept as Jwk;
}

/**
 * Loads and validates a JWKS document with the given `fetch`. Throws {@link AuthError}
 * `jwks_unavailable` if the request fails, the document is not a key set, it is longer than
 * {@link MAX_JWKS_LENGTH} or holds more than {@link MAX_JWKS_KEYS} keys: the document comes from
 * another party and is parsed, cached and tried key by key. Only the public members verification
 * uses are returned. Does not cache; callers cache as suits them.
 */
export async function fetchJwks(url: string, fetchFn: FetchLike): Promise<Jwks> {
  let body: unknown;
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    if (response.text) {
      const text = await response.text();
      if (text.length > MAX_JWKS_LENGTH) throw new Error("The key set is too large");
      body = JSON.parse(text);
    } else {
      body = await response.json();
    }
  } catch (cause) {
    throw new AuthError("jwks_unavailable", "The key set could not be loaded", { cause });
  }
  const parsed = v.safeParse(JwksSchema, body);
  if (!parsed.success) throw new AuthError("jwks_unavailable", "The key set is malformed");
  if (parsed.output.keys.length > MAX_JWKS_KEYS) {
    throw new AuthError("jwks_unavailable", "The key set holds too many keys");
  }
  return { keys: parsed.output.keys.map(publicMembers) };
}

/** A {@link JwksSource} that loads the key set from a URL with the given `fetch` on each use. */
export function remoteJwks(url: string, fetchFn: FetchLike): () => Promise<Jwks> {
  return () => fetchJwks(url, fetchFn);
}

/**
 * Verifies a compact JWS against a key set and returns its header and payload, without looking
 * at any claim. The key is chosen by the header's `kid`; without a `kid`, every key that fits the
 * algorithm is tried. If `options.typ` is given, the header's `typ` must equal it. Throws
 * {@link AuthError}; `unknown_key` when no key in the set fits.
 */
export async function verifyJwsWithJwks(
  token: string,
  source: JwksSource,
  options: { algorithms?: readonly JwsAlgorithm[]; typ?: string } = {},
): Promise<{ header: JwsHeader; payload: Uint8Array }> {
  const decoded = decodeJws(token);
  const algorithm = acceptedAlgorithm(decoded.header, options.algorithms);
  const jwks = typeof source === "function" ? await source() : source;
  const candidates = jwks.keys.filter(
    (jwk) =>
      jwkAlgorithm(jwk) === algorithm &&
      (decoded.header.kid === undefined || jwk.kid === decoded.header.kid),
  );
  if (candidates.length === 0)
    throw new AuthError("unknown_key", "No key in the set fits the token");
  let verified = false;
  for (const jwk of candidates) {
    let key: CryptoKey;
    try {
      key = await importPublicJwk(jwk);
    } catch {
      continue;
    }
    if (await verifyDecoded(decoded, algorithm, key)) {
      verified = true;
      break;
    }
  }
  if (!verified) throw new AuthError("bad_signature", "Signature does not verify");
  if (options.typ !== undefined && decoded.header.typ !== options.typ) {
    throw new AuthError("wrong_type", "The token is of another type");
  }
  return { header: decoded.header, payload: decoded.payload };
}

/**
 * Verifies a JWT against a key set (protocol §10). The keys are given directly or loaded by an
 * injected function ({@link remoteJwks}).
 *
 * The key is chosen as in {@link verifyJwsWithJwks}. Then `typ`, `exp`, `nbf`, `iss` and `aud`
 * are checked as in `verifyJwt`. Throws {@link AuthError}; `unknown_key` when no key in the set
 * fits.
 */
export async function verifyWithJwks(
  token: string,
  source: JwksSource,
  options: JwtVerifyOptions = {},
): Promise<{ header: JwsHeader; claims: Record<string, unknown> }> {
  const { header, payload } = await verifyJwsWithJwks(
    token,
    source,
    options.algorithms === undefined ? {} : { algorithms: options.algorithms },
  );
  const claims = parseClaims(payload);
  checkJwt(header, claims, options);
  return { header, claims };
}
