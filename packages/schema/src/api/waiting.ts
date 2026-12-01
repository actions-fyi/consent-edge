/**
 * Bodies of `POST /v1/apps/{app}/waiting` (protocol §11, "Waiting records"): a Worker says how
 * many records it holds for retry because core has not taken them yet.
 */
import * as v from "valibot";
import { TimestampSchema } from "../time.ts";

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/waiting`: the number of records the
 * calling Worker holds in durable storage for retry, since when the oldest of them waits, and
 * when the Worker counted. `since` is `null` exactly when nothing waits. It names no party and
 * no record. Who reports (the middleware or the app) follows from the token.
 */
export const WaitingReportSchema = v.pipe(
  v.strictObject({
    waiting: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
    since: v.nullable(TimestampSchema),
    reportedAt: TimestampSchema,
  }),
  v.check(
    (report) => (report.waiting === 0) === (report.since === null),
    "since is null exactly when nothing waits",
  ),
);
/** Request body of `POST /v1/apps/{app}/waiting`. */
export type WaitingReport = v.InferOutput<typeof WaitingReportSchema>;

/** Who holds records for retry: the middleware (`gate`) or the app. */
export const WAITING_SOURCES = ["gate", "app"] as const;
/** One of {@link WAITING_SOURCES}. */
export type WaitingSource = (typeof WAITING_SOURCES)[number];

/**
 * Valibot schema for the response of `POST /v1/apps/{app}/waiting`: the report as core now
 * holds it for the caller. A report that was counted before the one core holds changes nothing.
 */
export const WaitingReportResponseSchema = v.object({
  source: v.picklist(WAITING_SOURCES),
  waiting: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  since: v.nullable(TimestampSchema),
  reportedAt: TimestampSchema,
});
/** Response body of `POST /v1/apps/{app}/waiting`. */
export type WaitingReportResponse = v.InferOutput<typeof WaitingReportResponseSchema>;
