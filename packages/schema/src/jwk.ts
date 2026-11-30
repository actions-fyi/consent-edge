/**
 * Keys: Ed25519 key pairs, JWK and JWKS (protocol §1, §10; RFC 7517, RFC 8037).
 */
import * as v from "valibot";
import { AuthError } from "./auth-error.ts";
import { base64UrlEncode } from "./base64url.ts";
import { sha256Bytes } from "./hash.ts";

/** Valibot schema for a public JWK as published in a JWKS. Other members are kept. */
export const JwkSchema = v.looseObject({
  kty: v.string(),
  kid: v.exactOptional(v.string()),
  alg: v.exactOptional(v.string()),
  use: v.exactOptional(v.string()),
  crv: v.exactOptional(v.string()),
  x: v.exactOptional(v.string()),
  n: v.exactOptional(v.string()),
  e: v.exactOptional(v.string()),
});
/** A public key in JWK form. */
export type Jwk = v.InferOutput<typeof JwkSchema>;

/** Valibot schema for a JWK Set, the document at `/.well-known/jwks.json`. */
export const JwksSchema = v.looseObject({ keys: v.array(JwkSchema) });
/** A JWK Set. */
export type Jwks = v.InferOutput<typeof JwksSchema>;

/** An Ed25519 public JWK. */
export type Ed25519PublicJwk = {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  alg: "EdDSA";
  use: "sig";
};

/** An Ed25519 private JWK. Keep it in a secret; never publish it. */
export type Ed25519PrivateJwk = Ed25519PublicJwk & {
  d: string;
};

/** What `exportKey("jwk")` yields for an Ed25519 key; typed alike under DOM and Workers types. */
type OkpJwk = { kty?: string; crv?: string; x?: string; d?: string };

const ED25519 = { name: "Ed25519" } as const;
const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

/** The JWS algorithms this package can verify. It signs with `EdDSA` only. */
export type JwsAlgorithm = "EdDSA" | "RS256";

/** Generates an extractable Ed25519 key pair with WebCrypto. */
export async function generateEd25519KeyPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(ED25519, true, ["sign", "verify"])) as CryptoKeyPair;
}

/** RFC 7638 thumbprint of an Ed25519 public key, base64url. Used as the default `kid`. */
export async function ed25519Thumbprint(x: string): Promise<string> {
  return base64UrlEncode(await sha256Bytes(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`));
}

/** Exports an Ed25519 public key as a JWK. `kid` defaults to the RFC 7638 thumbprint. */
export async function exportPublicJwk(
  publicKey: CryptoKey,
  kid?: string,
): Promise<Ed25519PublicJwk> {
  const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as OkpJwk;
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    throw new TypeError("Not an Ed25519 key");
  }
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: jwk.x,
    kid: kid ?? (await ed25519Thumbprint(jwk.x)),
    alg: "EdDSA",
    use: "sig",
  };
}

/** Exports an extractable Ed25519 private key as a JWK, for storing it as a secret. */
export async function exportPrivateJwk(
  privateKey: CryptoKey,
  kid?: string,
): Promise<Ed25519PrivateJwk> {
  const jwk = (await crypto.subtle.exportKey("jwk", privateKey)) as OkpJwk;
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string" || !jwk.d) {
    throw new TypeError("Not an Ed25519 private key");
  }
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: jwk.x,
    d: jwk.d,
    kid: kid ?? (await ed25519Thumbprint(jwk.x)),
    alg: "EdDSA",
    use: "sig",
  };
}

/** Imports an Ed25519 private JWK for signing. */
export async function importPrivateJwk(jwk: {
  kty: string;
  crv?: string;
  x?: string;
  d?: string;
}): Promise<CryptoKey> {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.x || !jwk.d) {
    throw new TypeError("Not an Ed25519 private JWK");
  }
  return crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d },
    ED25519,
    false,
    ["sign"],
  );
}

/** The JWS algorithm a public JWK can verify, or `undefined` if this package cannot use it. */
export function jwkAlgorithm(jwk: Jwk): JwsAlgorithm | undefined {
  if (jwk.use !== undefined && jwk.use !== "sig") return undefined;
  if (jwk.kty === "OKP" && jwk.crv === "Ed25519" && jwk.x) {
    return jwk.alg === undefined || jwk.alg === "EdDSA" || jwk.alg === "Ed25519"
      ? "EdDSA"
      : undefined;
  }
  if (jwk.kty === "RSA" && jwk.n && jwk.e) {
    return jwk.alg === undefined || jwk.alg === "RS256" ? "RS256" : undefined;
  }
  return undefined;
}

/**
 * Imports a public JWK for verification: Ed25519 (`EdDSA`), or RSA for `RS256` (the tokens of
 * GitHub Actions OIDC and Cloudflare Access, protocol §10). Throws {@link AuthError}
 * `unsupported_algorithm` for other keys.
 */
export async function importPublicJwk(jwk: Jwk): Promise<CryptoKey> {
  const algorithm = jwkAlgorithm(jwk);
  try {
    if (algorithm === "EdDSA") {
      return await crypto.subtle.importKey(
        "jwk",
        { kty: "OKP", crv: "Ed25519", x: jwk.x as string },
        ED25519,
        true,
        ["verify"],
      );
    }
    if (algorithm === "RS256") {
      return await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n as string, e: jwk.e as string },
        RS256,
        true,
        ["verify"],
      );
    }
  } catch (cause) {
    throw new AuthError("unknown_key", "The JWK could not be imported", { cause });
  }
  throw new AuthError("unsupported_algorithm", "Only Ed25519 and RSA (RS256) keys are supported");
}

/** WebCrypto parameters for a JWS algorithm. */
export function verifyParams(algorithm: JwsAlgorithm): { name: string } {
  return algorithm === "EdDSA" ? ED25519 : { name: RS256.name };
}
