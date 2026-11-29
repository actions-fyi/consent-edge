/**
 * Documents and their current state for an app (protocol §5, §8).
 */
import type { Hash, Timestamp } from "@consentedge/schema";
import type { PolicyVersionRow } from "../store/index.ts";

export { INSTRUMENT_DOCUMENTS } from "../policy/documents.ts";

/** What is in force for one document of an app. */
export interface DocumentState {
  document: string;
  /** The current revision: the highest among the published versions. */
  revision: number;
  /** The published version that came into force last; prompts name it. */
  latest: { id: Hash; effectiveAt: Timestamp };
  /**
   * Subjects who have seen no version from this moment on are due a notice: the effective date of
   * the last published version that was not an editorial change (protocol §4), or of the first
   * version if all were.
   */
  noticeFrom: Timestamp;
  /** Effective date of every published version, by ID. */
  effectiveAt: ReadonlyMap<Hash, Timestamp>;
}

/**
 * Groups an app's published policy versions by document. Versions for several locales and
 * regions of one document share its revision; `latest` is the newest of them by effective date,
 * then ID.
 */
export function documentStates(published: readonly PolicyVersionRow[]): Map<string, DocumentState> {
  const byDocument = new Map<string, PolicyVersionRow[]>();
  for (const row of published) {
    if (row.state !== "published") continue;
    const rows = byDocument.get(row.version.document) ?? [];
    rows.push(row);
    byDocument.set(row.version.document, rows);
  }
  const states = new Map<string, DocumentState>();
  for (const [document, rows] of byDocument) {
    const ordered = rows.toSorted(
      (a, b) =>
        a.version.effectiveAt.localeCompare(b.version.effectiveAt) || a.id.localeCompare(b.id),
    );
    const first = ordered[0];
    const latest = ordered.at(-1);
    if (!first || !latest) continue;
    const announced = ordered.findLast((row) => row.tier !== "editorial") ?? first;
    states.set(document, {
      document,
      revision: Math.max(...ordered.map((row) => row.revision)),
      latest: { id: latest.id, effectiveAt: latest.version.effectiveAt },
      noticeFrom: announced.version.effectiveAt,
      effectiveAt: new Map(ordered.map((row) => [row.id, row.version.effectiveAt])),
    });
  }
  return states;
}
