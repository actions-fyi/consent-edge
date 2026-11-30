/**
 * The error thrown when a token or signature is not acceptable (protocol §10).
 */

/** Why verification failed. */
export type AuthErrorCode =
  | "malformed"
  | "unsupported_algorithm"
  | "unknown_key"
  | "bad_signature"
  | "wrong_type"
  | "expired"
  | "not_yet_valid"
  | "lifetime_too_long"
  | "wrong_issuer"
  | "wrong_audience"
  | "invalid_claims"
  | "request_mismatch"
  | "jwks_unavailable";

/** Thrown by the verify functions. `code` says why; the message never contains the token. */
export class AuthError extends Error {
  override readonly name = "AuthError";
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
