/**
 * The scheduled work of core (protocol §6: `approved` to `in_force` when `effectiveAt` has come;
 * protocol §11: requests; architecture: "R2: archive of old events").
 */
import { toTimestamp } from "@consentedge/schema";
import { archiveOldEvents } from "./archive/archive.ts";
import { readConfig } from "./config.ts";
import { defaultDeps } from "./deps.ts";
import { writeCheckpoint } from "./log/checkpoint.ts";
import type { Deps } from "./env.ts";
import { enforceDuePolicies } from "./policy/lifecycle.ts";
import { REPORT_RETENTION_DAYS } from "./reports/intake.ts";
import { retryWaiting } from "./queue.ts";
import { pollOpenRequests } from "./requests/service.ts";
import { ensureSchema, openStore } from "./store/index.ts";

/** What one scheduled run did. */
export interface ScheduledReport {
  /** The policy versions that came into force. */
  inForce: { app: string; number: number }[];
  /** Requests whose status changed after asking their app. Null if core has no origin to sign with. */
  requestsChanged: number | null;
  /** Log segments written to the archive. */
  archived: number;
  /** Expired token IDs forgotten. */
  tokensForgotten: number;
  /** Findings, drift reports and violations removed because they were not seen for long. */
  reportsPruned: number;
  /** Waiting messages that were delivered in this run, and how many still wait. */
  waiting: { delivered: number; waiting: number };
}

/** Runs a job; a job that throws yields `fallback`, and the next run tries again. */
async function quietly<T>(job: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await job();
  } catch {
    return fallback;
  }
}

/**
 * Runs the scheduled jobs once, each on its own: a failing job does not stop the others, and the
 * next run tries again.
 *
 * 1. Brings the approved policy versions that are due into force, and tells their apps.
 * 2. Asks the apps about the requests they are working on.
 * 3. Writes old stretches of the log to the archive, if `ARCHIVE_AFTER_DAYS` is set.
 * 4. Signs the head of the log and keeps it in the archive bucket, so that a log cut back or
 *    rewritten later is noticed.
 * 5. Forgets the IDs of identity tokens that have expired, and write budgets that have ended.
 * 6. Removes findings, drift reports and violations that were not seen for 90 days.
 * 7. Offers again the messages core took from its dead-letter queue, until they are taken
 *    (protocol §11, "Waiting records").
 */
export async function runScheduled(
  env: Env,
  now: number = Date.now(),
  deps: Deps = defaultDeps(),
): Promise<ScheduledReport> {
  await ensureSchema(env);
  const store = openStore(env);
  // There is no request to take an origin from: `CORE_ORIGIN` must name it.
  const origin = (env.CORE_ORIGIN ?? "").trim().replace(/\/+$/, "");
  const config = readConfig(env, origin === "" ? "https://core.invalid" : origin);
  const inForce = await quietly(
    () =>
      enforceDuePolicies({
        store,
        queue: env.WEBHOOK_QUEUE,
        now,
        ...(origin === "" ? {} : { origin }),
      }),
    [],
  );
  const requestsChanged =
    origin === ""
      ? null
      : await quietly(
          () =>
            pollOpenRequests({
              store,
              queue: env.WEBHOOK_QUEUE,
              now,
              env,
              deps: { ...deps, now: () => now },
              origin,
            }),
          0,
        );
  const archived = await quietly(
    async () =>
      (
        await archiveOldEvents({
          store,
          bucket: env.ARCHIVE,
          now,
          afterDays: config.archiveAfterDays,
        })
      ).length,
    0,
  );
  // After archiving: the head as it is now, signed and kept outside the database.
  await quietly(() => writeCheckpoint(store, env.ARCHIVE, env, now), null);
  const tokensForgotten = await quietly(() => store.forgetExpiredTokens(toTimestamp(now)), 0);
  await quietly(() => store.forgetExpiredBudgets(toTimestamp(now)), 0);
  const reportsPruned = await quietly(
    () => store.pruneReports(toTimestamp(now - REPORT_RETENTION_DAYS * 86_400_000)),
    0,
  );
  const waiting = await quietly(() => retryWaiting(env, store, { ...deps, now: () => now }), {
    delivered: 0,
    waiting: 0,
  });
  return { inForce, requestsChanged, archived, tokensForgotten, reportsPruned, waiting };
}
