/**
 * Reading the issuer of a token before it is verified.
 */
import { decodeJws, parseClaims } from "./jws.ts";

/**
 * The `iss` claim of an unverified token, so that the verifier can look up the issuer's keys.
 * Returns `undefined` if the token is malformed or has no string `iss`. Nothing else in an
 * unverified token may be trusted, and the issuer only after verification against its keys.
 */
export function unverifiedIssuer(token: string): string | undefined {
  try {
    const { iss } = parseClaims(decodeJws(token).payload);
    return typeof iss === "string" ? iss : undefined;
  } catch {
    return undefined;
  }
}
