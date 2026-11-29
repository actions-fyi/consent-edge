/**
 * The types of log checkpoints, apart from the code that signs and reads them, so that the
 * dashboard can name them without the Worker's bindings.
 */
import type { Hash, Timestamp } from "@consentedge/schema";

/** A signed statement of where the log ended at one moment. */
export interface Checkpoint {
  seq: number;
  hash: Hash;
  at: Timestamp;
}

/** What comparing the log with the latest checkpoint gave. */
export interface CheckpointCheck {
  /**
   * `none`: no checkpoint was written yet. `ok`: the log still holds the checkpoint's entry.
   * `truncated`: the log ends before the checkpoint's position. `rewritten`: the entry at that
   * position has another hash. `invalid`: the stored checkpoint is not one core signed.
   */
  status: "none" | "ok" | "truncated" | "rewritten" | "invalid";
  ok: boolean;
  /** The checkpoint, when one could be read. */
  checkpoint?: Checkpoint;
}
