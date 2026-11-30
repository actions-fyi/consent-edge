/**
 * Differences between two versions of a policy: which sections were added, removed or changed,
 * and within a changed section which words. The privacy contact reads this before approving.
 */

/** A section of a policy version: what identifies it, and its text. */
export interface DiffSection {
  /** Sections with the same hash are the same section. */
  hash: string;
  text: string;
  /** What the section is called in the comparison, e.g. a declaration's ID. */
  title?: string;
}

/** A run of text that both versions share, or that only one has. */
export interface WordPart {
  kind: "same" | "added" | "removed";
  text: string;
}

/** What happened to one section between the earlier and the later version. */
export type SectionChange =
  | { kind: "unchanged"; section: DiffSection }
  | { kind: "added"; section: DiffSection }
  | { kind: "removed"; section: DiffSection }
  | { kind: "changed"; before: DiffSection; after: DiffSection; parts: WordPart[] };

/** How many sections of each kind a comparison found. */
export type DiffSummary = Record<SectionChange["kind"], number>;

/** Above this many table cells a word comparison is not attempted. */
const MAX_CELLS = 4_000_000;

/** Two sections that share at least this part of their words are one section that changed. */
const SAME_SECTION = 0.3;

/**
 * The longest common subsequence of two lists, as pairs of indexes, by dynamic programming.
 * Returns null when the lists are too long to compare.
 */
function commonPairs<T>(a: readonly T[], b: readonly T[]): [number, number][] | null {
  const rows = a.length + 1;
  const columns = b.length + 1;
  if (rows * columns > MAX_CELLS) return null;
  const lengths = new Uint32Array(rows * columns);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * columns + j] =
        a[i] === b[j]
          ? (lengths[(i + 1) * columns + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * columns + j] ?? 0, lengths[i * columns + j + 1] ?? 0);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if ((lengths[(i + 1) * columns + j] ?? 0) >= (lengths[i * columns + j + 1] ?? 0)) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

/** Splits text into words and the white space between them, losing nothing. */
export function tokens(text: string): string[] {
  return text.split(/(\s+)/).filter((token) => token !== "");
}

function push(parts: WordPart[], kind: WordPart["kind"], text: string): void {
  if (text === "") return;
  const last = parts.at(-1);
  if (last?.kind === kind) last.text += text;
  else parts.push({ kind, text });
}

/**
 * Makes a word comparison readable: white space that both texts share between two changes is
 * counted with the changes, so that "90 days" against "2 years" is one replacement, not two.
 */
function joinChanges(parts: readonly WordPart[]): WordPart[] {
  const joined: WordPart[] = [];
  let removed = "";
  let added = "";
  const flush = (): void => {
    push(joined, "removed", removed);
    push(joined, "added", added);
    removed = "";
    added = "";
  };
  for (const [index, part] of parts.entries()) {
    const between =
      part.kind === "same" &&
      part.text.trim() === "" &&
      (removed !== "" || added !== "") &&
      parts[index + 1] !== undefined &&
      parts[index + 1]?.kind !== "same";
    if (part.kind === "removed" || between) removed += part.text;
    if (part.kind === "added" || between) added += part.text;
    if (part.kind === "same" && !between) {
      flush();
      push(joined, "same", part.text);
    }
  }
  flush();
  return joined;
}

/**
 * Compares two texts word by word. The parts, read in order, give the earlier text when `added`
 * parts are skipped and the later text when `removed` parts are skipped.
 */
export function diffWords(before: string, after: string): WordPart[] {
  const a = tokens(before);
  const b = tokens(after);
  const pairs = commonPairs(a, b);
  const parts: WordPart[] = [];
  if (pairs === null) {
    push(parts, "removed", before);
    push(parts, "added", after);
    return parts;
  }
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of [...pairs, [a.length, b.length] as [number, number]]) {
    push(parts, "removed", a.slice(i, nextI).join(""));
    push(parts, "added", b.slice(j, nextJ).join(""));
    if (nextI < a.length) push(parts, "same", a[nextI] ?? "");
    i = nextI + 1;
    j = nextJ + 1;
  }
  return joinChanges(parts);
}

/** The share of words two texts have in common, between 0 and 1. */
export function similarity(before: string, after: string): number {
  const a = tokens(before).filter((token) => token.trim() !== "");
  const b = tokens(after).filter((token) => token.trim() !== "");
  if (a.length === 0 && b.length === 0) return 1;
  const pairs = commonPairs(a, b);
  if (pairs === null) return 0;
  return (2 * pairs.length) / (a.length + b.length);
}

/**
 * Compares the sections of two versions of a document, in the order of the later version.
 * Sections with the same hash are unchanged. Between them, a removed and an added section at the
 * same place whose texts resemble each other are reported as one changed section, with its words
 * compared; otherwise as one removed and one added.
 */
export function diffSections(
  before: readonly DiffSection[],
  after: readonly DiffSection[],
): SectionChange[] {
  const pairs =
    commonPairs(
      before.map((section) => section.hash),
      after.map((section) => section.hash),
    ) ?? [];
  const changes: SectionChange[] = [];
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of [...pairs, [before.length, after.length] as [number, number]]) {
    const removed = before.slice(i, nextI);
    const added = after.slice(j, nextJ);
    while (removed.length > 0 || added.length > 0) {
      const old = removed[0];
      const fresh = added[0];
      if (old && fresh && similarity(old.text, fresh.text) >= SAME_SECTION) {
        changes.push({
          kind: "changed",
          before: old,
          after: fresh,
          parts: diffWords(old.text, fresh.text),
        });
        removed.shift();
        added.shift();
      } else if (old) {
        changes.push({ kind: "removed", section: old });
        removed.shift();
      } else if (fresh) {
        changes.push({ kind: "added", section: fresh });
        added.shift();
      }
    }
    const same = after[nextJ];
    if (same) changes.push({ kind: "unchanged", section: same });
    i = nextI + 1;
    j = nextJ + 1;
  }
  return changes;
}

/** Counts the changes of each kind. */
export function summarise(changes: readonly SectionChange[]): DiffSummary {
  const summary: DiffSummary = { unchanged: 0, added: 0, removed: 0, changed: 0 };
  for (const change of changes) summary[change.kind] += 1;
  return summary;
}
