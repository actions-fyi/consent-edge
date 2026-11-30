/**
 * SHA-256 hashes written `sha256:<hex>` (protocol §1).
 */
import * as v from "valibot";
import { canonicalize } from "./canonical.ts";

const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** Valibot schema for a hash: `sha256:` followed by 64 lowercase hex digits (protocol §1). */
export const HashSchema = v.pipe(
  v.string(),
  v.regex(HASH_PATTERN, "Expected sha256:<64 lowercase hex digits>"),
  v.brand("Hash"),
);

/** A SHA-256 hash in the protocol's written form, `sha256:<hex>`. */
export type Hash = v.InferOutput<typeof HashSchema>;

/** True when the value is a well-formed {@link Hash}. */
export function isHash(value: unknown): value is Hash {
  return typeof value === "string" && HASH_PATTERN.test(value);
}

/** Returns the value as a {@link Hash}, or throws a `TypeError` if it is not well-formed. */
export function asHash(value: string): Hash {
  if (!isHash(value)) throw new TypeError(`Not a hash: ${value}`);
  return value;
}

/** The 64 hex digits of a {@link Hash}, without the `sha256:` prefix. */
export function hashHex(hash: Hash): string {
  return hash.slice(7);
}

const encoder = new TextEncoder();

/** Lowercase hex of the bytes. */
export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** SHA-256 of a string (as UTF-8) or of bytes, as raw bytes. */
export async function sha256Bytes(input: string | Uint8Array): Promise<Uint8Array> {
  const data = typeof input === "string" ? encoder.encode(input) : input;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
}

/** SHA-256 of a string (as UTF-8) or of bytes, as 64 lowercase hex digits (protocol §1). */
export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(input));
}

/** SHA-256 of a string (as UTF-8) or of bytes, written `sha256:<hex>` (protocol §1). */
export async function hashString(input: string | Uint8Array): Promise<Hash> {
  return `sha256:${await sha256Hex(input)}` as Hash;
}

/**
 * Hash of a JSON value: SHA-256 over the UTF-8 bytes of its RFC 8785 canonical form, written
 * `sha256:<hex>` (protocol §1). Policies, declarations, graphs, proofs and events are identified this way.
 */
export async function hashCanonical(value: unknown): Promise<Hash> {
  return hashString(canonicalize(value));
}
