/**
 * Bodies of the endpoints the middleware reports to: findings, drift and Content-Security-Policy
 * reports (protocol §11, §12). The middleware sends them after the response, in batches.
 */
import * as v from "valibot";
import { CspViolationSchema, DriftReportSchema, FindingSchema } from "../findings.ts";
import { TimestampSchema } from "../time.ts";

/** Most entries in one report. */
export const MAX_REPORT_ENTRIES = 500;

function batch<S extends v.GenericSchema>(schema: S) {
  return v.pipe(v.array(schema), v.minLength(1), v.maxLength(MAX_REPORT_ENTRIES));
}

/** Valibot schema for the request of `POST /v1/apps/{app}/findings`. */
export const FindingsRequestSchema = v.strictObject({ findings: batch(FindingSchema) });
/** Request body of `POST /v1/apps/{app}/findings`. */
export type FindingsRequest = v.InferOutput<typeof FindingsRequestSchema>;

/** Valibot schema for the request of `POST /v1/apps/{app}/drift`. */
export const DriftRequestSchema = v.strictObject({ reports: batch(DriftReportSchema) });
/** Request body of `POST /v1/apps/{app}/drift`. */
export type DriftRequest = v.InferOutput<typeof DriftRequestSchema>;

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/csp-reports`: the violations the
 * middleware read from browsers' reports (`parseCspReport`), normalised, and when it received
 * them. Core decides them against the policy in force and keeps findings.
 */
export const CspReportsRequestSchema = v.strictObject({
  reports: batch(CspViolationSchema),
  receivedAt: TimestampSchema,
});
/** Request body of `POST /v1/apps/{app}/csp-reports`. */
export type CspReportsRequest = v.InferOutput<typeof CspReportsRequestSchema>;

/** Valibot schema for the response of the three report endpoints: how many entries were kept. */
export const ReportResponseSchema = v.object({
  accepted: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
/** Response body of the three report endpoints. */
export type ReportResponse = v.InferOutput<typeof ReportResponseSchema>;
