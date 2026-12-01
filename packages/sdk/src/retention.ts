/**
 * The retention sweep: data of a declaration that is older than the declaration's retention is
 * removed from every store that names the declaration (protocol §3, `retention`).
 */
import { durationSeconds } from "@consentedge/schema";
import { dropHoldingsBefore, storeTarget } from "./holdings.ts";
import type { Instance } from "./instance.ts";

/** What one run of {@link sweepRetention} did. */
export interface RetentionRun {
  /** Declarations with a retention whose stores were swept. */
  swept: number;
  /** Sweeps that failed. */
  failed: number;
}

/**
 * Sweeps every store for every declaration of the build that has a retention. A declaration
 * without retention has no limit. Idempotent.
 */
export async function sweepRetention(inst: Instance): Promise<RetentionRun> {
  const run: RetentionRun = { swept: 0, failed: 0 };
  for (const declaration of inst.declarations.values()) {
    if (declaration.retention === undefined) continue;
    const cutoff = inst.now() - durationSeconds(declaration.retention) * 1000;
    let failed = false;
    for (const store of inst.stores) {
      if (!store.declarations.includes(declaration.id)) continue;
      try {
        await store.sweep(inst, declaration.id, cutoff);
        // A holding nothing renewed since the cutoff names data the sweep removed.
        await dropHoldingsBefore(inst, storeTarget(store.id), declaration.id, cutoff);
      } catch (error) {
        failed = true;
        inst.report("retention", error);
      }
    }
    if (failed) run.failed++;
    else run.swept++;
  }
  return run;
}
