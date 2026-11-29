/**
 * Retention enforcement (legal mapping R3): a sweep that asks the app to delete the records of
 * each purpose that are older than the purpose's declared retention.
 */
import { durationSeconds, toTimestamp, type PurposeId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { purposeStoreItems } from "./declared.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** What one sweep did. */
export interface RetentionRun {
  /** Purposes whose callback ran. */
  swept: PurposeId[];
  /** Purposes whose callback threw. Tried again by the next sweep. */
  failed: PurposeId[];
  /**
   * Purposes that declare a retention and store data, but have no callback registered. Nothing
   * enforces their retention: register one.
   */
  unhandled: PurposeId[];
}

/**
 * Calls the registered retention callback of every purpose in the published manifest that
 * declares a `retention`, with the instant before which records are too old. The SDK does not
 * know the app's tables: the callback does the deleting.
 */
export async function sweepRetention(ctx: Context): Promise<RetentionRun> {
  const snapshot = await loadSnapshot(ctx);
  const run: RetentionRun = { swept: [], failed: [], unhandled: [] };
  for (const purpose of snapshot.purposes.values()) {
    if (purpose.retention === undefined) continue;
    const stores = purposeStoreItems(snapshot.manifest, purpose.id);
    const callback = ctx.options.retention?.[purpose.id];
    if (!callback) {
      if (stores.exclusive.length + stores.shared.length > 0) run.unhandled.push(purpose.id);
      continue;
    }
    try {
      await callback({
        purpose: purpose.id,
        retention: purpose.retention,
        olderThan: toTimestamp(ctx.now() - durationSeconds(purpose.retention) * 1000),
        ...stores,
      });
      run.swept.push(purpose.id);
    } catch (error) {
      ctx.report("retention", error);
      run.failed.push(purpose.id);
    }
  }
  return run;
}
