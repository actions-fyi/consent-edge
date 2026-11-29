/**
 * Section text normalisation and hashing (protocol §3).
 */
import { hashString, type Hash } from "./hash.ts";

/**
 * Normalises section text before hashing (protocol §3: "Unicode NFC, LF line endings, trailing
 * whitespace removed"). In this order:
 *
 * 1. Unicode Normalization Form C.
 * 2. `CR LF` and lone `CR` become `LF`.
 * 3. Spaces (U+0020) and tabs (U+0009) before each `LF` and at the end of the text are removed.
 * 4. All `LF` at the end of the text are removed. The result has no final newline.
 */
export function normalizeSectionText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+(?=\n|$)/g, "")
    .replace(/\n+$/, "");
}

/**
 * Hash of a section: SHA-256 over the UTF-8 bytes of the normalised text (protocol §3). Template
 * variables are resolved before this is called (at publish time, never at request time).
 */
export async function hashSection(text: string): Promise<Hash> {
  return hashString(normalizeSectionText(text));
}
