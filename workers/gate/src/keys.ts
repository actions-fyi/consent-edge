/**
 * The middleware's own signing key and key set (protocol §12, "Key rotation"). The key set lists
 * the current key and the retired keys that are still accepted.
 */
import {
  ed25519Thumbprint,
  importPrivateJwk,
  jwkAlgorithm,
  JwksSchema,
  type Jwk,
  type Jwks,
  type TokenSigner,
} from "@consentedge/schema";
import * as v from "valibot";

/** The key the middleware signs with, and every public key it accepts. */
export interface GateKeys {
  signer: TokenSigner;
  /** The current key's ID. A cookie signed with another key is signed again. */
  kid: string;
  /** The public key set: the current key first, then the retired ones. */
  jwks: Jwks;
}

/** Thrown when `SIGNING_KEY` or `RETIRED_PUBLIC_KEYS` cannot be used. The message names no value. */
export class KeyConfigError extends Error {
  override readonly name = "KeyConfigError";
  readonly code = "key_config";
}

const PrivateKeySchema = v.object({
  kty: v.literal("OKP"),
  crv: v.literal("Ed25519"),
  x: v.string(),
  d: v.string(),
  kid: v.exactOptional(v.string()),
});

function publicJwk(jwk: Jwk): Jwk {
  // Only public members are ever published, whatever the variable holds.
  const kept: Record<string, string> = { kty: jwk.kty };
  for (const name of ["kid", "alg", "use", "crv", "x"] as const) {
    const value = jwk[name];
    if (typeof value === "string") kept[name] = value;
  }
  return kept as Jwk;
}

let cached: { source: string; keys: GateKeys } | undefined;

/**
 * Loads the keys from the secret `SIGNING_KEY` (an Ed25519 private JWK) and the variable
 * `RETIRED_PUBLIC_KEYS` (a JWKS, or empty). The result is kept for the isolate.
 */
export async function loadKeys(
  env: Pick<Env, "SIGNING_KEY" | "RETIRED_PUBLIC_KEYS">,
): Promise<GateKeys> {
  const source = `${env.SIGNING_KEY}\n${env.RETIRED_PUBLIC_KEYS ?? ""}`;
  if (cached?.source === source) return cached.keys;
  let parsed: v.InferOutput<typeof PrivateKeySchema>;
  try {
    parsed = v.parse(PrivateKeySchema, JSON.parse(env.SIGNING_KEY ?? ""));
  } catch {
    throw new KeyConfigError("SIGNING_KEY is not an Ed25519 private JWK");
  }
  const kid = parsed.kid ?? (await ed25519Thumbprint(parsed.x));
  const current: Jwk = { kty: "OKP", crv: "Ed25519", x: parsed.x, kid, alg: "EdDSA", use: "sig" };
  let retired: Jwk[] = [];
  if (env.RETIRED_PUBLIC_KEYS) {
    try {
      retired = v
        .parse(JwksSchema, JSON.parse(env.RETIRED_PUBLIC_KEYS))
        .keys.filter((jwk) => jwkAlgorithm(jwk) === "EdDSA" && jwk.kid !== kid)
        .map(publicJwk);
    } catch {
      throw new KeyConfigError("RETIRED_PUBLIC_KEYS is not a JWKS document");
    }
  }
  const keys: GateKeys = {
    signer: { privateKey: await importPrivateJwk(parsed), kid },
    kid,
    jwks: { keys: [current, ...retired] },
  };
  cached = { source, keys };
  return keys;
}
