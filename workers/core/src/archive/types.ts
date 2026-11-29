/**
 * The result of checking the archive, as plain data.
 */

/** Why an archived segment does not check out. */
export type ArchiveFault =
  /** The live log no longer has the hash the segment recorded at its start or end. */
  | "log_mismatch"
  /** Segments do not follow one another. */
  | "gap"
  /** The object is missing from the bucket. */
  | "object_missing"
  /** The object's bytes are not the ones that were written. */
  | "object_changed"
  /** The entries in the object do not form the chain the segment recorded. */
  | "chain_broken";

/** The result of `checkArchive`. */
export interface ArchiveCheck {
  segments: number;
  /** Position of the last archived entry; 0 when nothing is archived. */
  archivedUpTo: number;
  ok: boolean;
  /** The first segment that failed, and why. */
  fault?: { fromSeq: number; fault: ArchiveFault };
  /** True when the objects themselves were read and verified. */
  deep: boolean;
}
