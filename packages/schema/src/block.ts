/**
 * Text normalisation and the hash of a text block (protocol §3, "Hashes").
 */
import { hashString, type Hash } from "./hash.ts";

/**
 * Normalises a text block before it is hashed, stored or rendered (protocol §3). In this order:
 *
 * 1. Unicode Normalization Form C.
 * 2. `CR LF` and lone `CR` become `LF`.
 * 3. Spaces (U+0020) and tabs (U+0009) before each `LF` and at the end of the text are removed.
 * 4. All `LF` at the start and at the end of the text are removed.
 *
 * Other Unicode spaces are kept. The result has no final newline.
 */
export function normalizeBlockText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+(?=\n|$)/g, "")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
}

/**
 * Hash of a text block: SHA-256 over the UTF-8 bytes of the normalised text (protocol §3).
 * Variables and conditions of the template language are hashed as written.
 */
export async function hashBlock(text: string): Promise<Hash> {
  return hashString(normalizeBlockText(text));
}
