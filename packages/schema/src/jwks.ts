/**
 * Verifying tokens against a published key set (protocol §9: "Each party publishes keys at
 * `/.well-known/jwks.json`").
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import { importPublicJwk, jwkAlgorithm, JwksSchema, type Jwks } from "./jwk.ts";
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
}>;

/**
 * Loads and validates a JWKS document with the given `fetch`. Throws {@link AuthError}
 * `jwks_unavailable` if the request fails or the document is not a key set. Does not cache;
 * callers cache as suits them.
 */
export async function fetchJwks(url: string, fetchFn: FetchLike): Promise<Jwks> {
  let body: unknown;
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    body = await response.json();
  } catch (cause) {
    throw new AuthError("jwks_unavailable", "The key set could not be loaded", { cause });
  }
  const parsed = v.safeParse(JwksSchema, body);
  if (!parsed.success) throw new AuthError("jwks_unavailable", "The key set is malformed");
  return parsed.output;
}

/** A {@link JwksSource} that loads the key set from a URL with the given `fetch` on each use. */
export function remoteJwks(url: string, fetchFn: FetchLike): () => Promise<Jwks> {
  return () => fetchJwks(url, fetchFn);
}

/**
 * Verifies a JWT against a key set (protocol §9). The keys are given directly or loaded by an
 * injected function ({@link remoteJwks}).
 *
 * The key is chosen by the header's `kid`; without a `kid`, every key that fits the algorithm is
 * tried. Then `typ`, `exp`, `nbf`, `iss` and `aud` are checked as in `verifyJwt`. Throws
 * {@link AuthError}; `unknown_key` when no key in the set fits.
 */
export async function verifyWithJwks(
  token: string,
  source: JwksSource,
  options: JwtVerifyOptions = {},
): Promise<{ header: JwsHeader; claims: Record<string, unknown> }> {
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
  const claims = parseClaims(decoded.payload);
  checkJwt(decoded.header, claims, options);
  return { header: decoded.header, claims };
}
