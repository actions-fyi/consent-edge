/**
 * Protocol version and header names (protocol §1, §14).
 */

/** The protocol's major version. `0` means unstable (protocol §14). */
export const PROTOCOL_VERSION = 0;

/** The type of {@link PROTOCOL_VERSION}; the value of `v` in manifests, events and policy versions. */
export type ProtocolVersion = typeof PROTOCOL_VERSION;

/** Header every request and response carries, with the value `"0"` (protocol §1). */
export const PROTOCOL_HEADER = "Consentedge-Protocol";

/** Header in which the gate passes the entitlement token to the origin (protocol §8). */
export const ENTITLEMENTS_HEADER = "Consentedge-Entitlements";

/** Header that carries core's request signature on calls to the app (protocol §10). */
export const SIGNATURE_HEADER = "Consentedge-Signature";

/** Where each party publishes its keys (protocol §1). */
export const JWKS_PATH = "/.well-known/jwks.json";

/**
 * True when a `Consentedge-Protocol` header value names a version this implementation speaks.
 * A missing header is not accepted (protocol §1: every request and response carries it).
 */
export function isSupportedProtocol(headerValue: string | null | undefined): boolean {
  return headerValue === String(PROTOCOL_VERSION);
}
