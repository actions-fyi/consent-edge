/**
 * Retention enforcement (legal mapping R3): a sweep that asks the app to delete the records of
 * each purpose that are older than the purpose's declared retention.
 */
import { durationSeconds, toTimestamp, type PurposeId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { purposesWithoutRetention } from "./coverage.ts";
import { purposeStoreItems } from "./declared.ts";
import { MissingCallbackError } from "./errors.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** What one sweep did. */
export interface RetentionRun {
  /** Purposes whose callback ran. */
  swept: PurposeId[];
  /** Purposes whose callback threw. Tried again by the next sweep. */
  failed: PurposeId[];
  /**
   * Purposes that store data but have no callback registered, or declare no retention. Nothing
   * limits how long their data is kept: declare a retention and register a callback. Reported
   * through `onError` at every sweep.
   */
  unhandled: PurposeId[];
}

/**
 * Calls the registered retention callback of every purpose in the published manifest that
 * declares a `retention`, with the instant before which records are too old. The SDK does not
 * know the app's tables: the callback does the deleting. Purposes that store data and have no
 * callback or no retention are reported, so that a retention nobody enforces does not go
 * unnoticed.
 */
export async function sweepRetention(ctx: Context): Promise<RetentionRun> {
  const snapshot = await loadSnapshot(ctx);
  const run: RetentionRun = {
    swept: [],
    failed: [],
    unhandled: snapshot.manifest
      ? purposesWithoutRetention(snapshot.manifest, ctx.options.retention)
      : [],
  };
  if (run.unhandled.length > 0) {
    ctx.report("retention", new MissingCallbackError("retention", run.unhandled));
  }
  for (const purpose of snapshot.purposes.values()) {
    if (purpose.retention === undefined) continue;
    const stores = purposeStoreItems(snapshot.manifest, purpose.id);
    const callback = ctx.options.retention?.[purpose.id];
    if (!callback) continue;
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
