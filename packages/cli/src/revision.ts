/**
 * Raises the revision of declarations in the text of a `PRIVACY.md` (protocol §3, §13), leaving
 * every other character of the file as it is.
 */
import { COMMENT_END, DECLARATION_MARKER } from "@consentedge/schema";

/** The revision a declaration is raised to. */
export interface Raise {
  /** The line its comment opens on, counted from 1 (`parsePrivacyMd` gives it). */
  line: number;
  revision: number;
}

// An attribute line of a declaration's comment: "revision: 2" gives the name; "## Title" does not.
const ATTRIBUTE = /^(\s*)([a-z][a-z-]*)\s*:/;

/** The line end of a line: "a\r\n" gives "\r\n"; a last line without one gives "". */
function ending(line: string): string {
  return /(\r\n|\r|\n)$/.exec(line)?.[1] ?? "";
}

/**
 * Returns the text with the `revision` of each given declaration set. A declaration without a
 * `revision` line gets one after its `id` line. Line ends are kept.
 */
export function raiseRevisions(text: string, raises: readonly Raise[]): string {
  // Lines with their own line ends, so that the file is put together again unchanged.
  const lines = text.split(/(?<=\r\n|\r(?!\n)|\n)/);
  // From the last to the first, so that an inserted line moves nothing that is still to be read.
  for (const raise of raises.toSorted((a, b) => b.line - a.line)) {
    const start = raise.line - 1;
    if (lines[start]?.trimEnd() !== DECLARATION_MARKER) {
      throw new RangeError(`Line ${raise.line} does not open a declaration`);
    }
    let id: number | undefined;
    let done = false;
    for (let index = start + 1; index < lines.length; index++) {
      const line = lines[index] ?? "";
      if (line.trim() === COMMENT_END) break;
      const name = ATTRIBUTE.exec(line)?.[2];
      if (name === "id") id = index;
      if (name === "revision") {
        const indent = ATTRIBUTE.exec(line)?.[1] ?? "";
        lines[index] = `${indent}revision: ${raise.revision}${ending(line)}`;
        done = true;
        break;
      }
    }
    if (!done) {
      const after = id ?? start;
      const end = ending(lines[after] ?? "") || "\n";
      lines.splice(after + 1, 0, `revision: ${raise.revision}${end}`);
    }
  }
  return lines.join("");
}
