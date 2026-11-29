/**
 * Core's own signing key (protocol §1: "Each party publishes keys at `/.well-known/jwks.json`").
 *
 * The private key is the secret `SIGNING_KEY`: an Ed25519 JWK as JSON. To rotate, set a new
 * secret and move the old public key to the variable `RETIRED_PUBLIC_KEYS` (a JWKS document) for
 * as long as tokens signed with it may be in use.
 */
import { ed25519Thumbprint, importPrivateJwk, JwksSchema } from "@consentedge/schema";
import type { Ed25519PublicJwk, TokenSigner } from "@consentedge/schema";
import * as v from "valibot";
import { HttpProblem } from "../http/problem.ts";

const PrivateJwkSchema = v.object({
  kty: v.literal("OKP"),
  crv: v.literal("Ed25519"),
  x: v.string(),
  d: v.string(),
  kid: v.exactOptional(v.string()),
});

/** Core's key: what signs, and the public half that is published. */
export interface SigningKey extends TokenSigner {
  publicJwk: Ed25519PublicJwk;
}

let loaded: { secret: string; key: Promise<SigningKey> } | undefined;

async function importKey(secret: string): Promise<SigningKey> {
  const jwk = v.parse(PrivateJwkSchema, JSON.parse(secret));
  const kid = jwk.kid ?? (await ed25519Thumbprint(jwk.x));
  return {
    privateKey: await importPrivateJwk(jwk),
    kid,
    publicJwk: { kty: "OKP", crv: "Ed25519", x: jwk.x, kid, alg: "EdDSA", use: "sig" },
  };
}

/**
 * Core's signing key, imported once per isolate. Answers `internal` if the secret is missing or
 * not an Ed25519 private JWK; the detail names the setting, never its content.
 */
export async function signingKey(env: Pick<Env, "SIGNING_KEY">): Promise<SigningKey> {
  const secret = env.SIGNING_KEY as string | undefined;
  if (!secret) {
    throw new HttpProblem("internal", { detail: "The secret SIGNING_KEY is not set." });
  }
  if (loaded?.secret !== secret) {
    const key = importKey(secret);
    loaded = { secret, key };
  }
  try {
    return await loaded.key;
  } catch {
    throw new HttpProblem("internal", {
      detail: "The secret SIGNING_KEY is not an Ed25519 private JWK.",
    });
  }
}

/** The retired public keys from `RETIRED_PUBLIC_KEYS`, reduced to their public members. */
export function retiredKeys(env: Pick<Env, "RETIRED_PUBLIC_KEYS">): Ed25519PublicJwk[] {
  const configured = (env.RETIRED_PUBLIC_KEYS ?? "").trim();
  if (configured === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(configured);
  } catch {
    return [];
  }
  const jwks = v.safeParse(JwksSchema, parsed);
  if (!jwks.success) return [];
  return jwks.output.keys.flatMap((jwk) =>
    jwk.kty === "OKP" && jwk.crv === "Ed25519" && jwk.x && jwk.kid
      ? [{ kty: "OKP", crv: "Ed25519", x: jwk.x, kid: jwk.kid, alg: "EdDSA", use: "sig" } as const]
      : [],
  );
}

/** The key set core publishes: the current key first, then the retired ones. */
export async function publicKeys(
  env: Pick<Env, "SIGNING_KEY" | "RETIRED_PUBLIC_KEYS">,
): Promise<Ed25519PublicJwk[]> {
  const current = (await signingKey(env)).publicJwk;
  return [current, ...retiredKeys(env).filter((jwk) => jwk.kid !== current.kid)];
}
