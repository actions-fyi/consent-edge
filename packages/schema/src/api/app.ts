/**
 * Bodies of the endpoints the app implements (protocol §11, "Endpoints the app implements").
 * Core calls them with a signed request (`signRequest`).
 */
import * as v from "valibot";
import { RequestIdSchema } from "../events.ts";
import { DeclarationIdSchema, SubjectSchema } from "../identifiers.ts";
import { TimestampSchema } from "../time.ts";

/** Kinds of data-subject requests (glossary: Request). */
export const REQUEST_KINDS = ["export", "erasure"] as const;
/** One of {@link REQUEST_KINDS}. */
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** States of a request at the app. */
export const REQUEST_STATUSES = ["pending", "in_progress", "completed", "failed"] as const;
/** One of {@link REQUEST_STATUSES}. */
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/**
 * Valibot schema for the request of `POST /export`: the subject, core's request ID (the `request`
 * of the `request_export` event) and the deadline.
 */
export const ExportRequestSchema = v.strictObject({
  request: RequestIdSchema,
  subject: SubjectSchema,
  deadline: TimestampSchema,
});
/** Request body of `POST /export`. */
export type ExportRequest = v.InferOutput<typeof ExportRequestSchema>;

/**
 * Valibot schema for the request of `POST /erase`: like an export, with an optional `declaration`
 * to erase only the data labelled with that declaration.
 */
export const EraseRequestSchema = v.strictObject({
  request: RequestIdSchema,
  subject: SubjectSchema,
  declaration: v.exactOptional(DeclarationIdSchema),
  deadline: TimestampSchema,
});
/** Request body of `POST /erase`. */
export type EraseRequest = v.InferOutput<typeof EraseRequestSchema>;

/**
 * Valibot schema for the response of `POST /export` and `POST /erase`: the ID under which the app
 * tracks the request, for `GET /requests/{id}`. The app may reuse core's request ID.
 */
export const RequestAcceptedResponseSchema = v.object({ id: RequestIdSchema });
/** Response body of `POST /export` and `POST /erase`. */
export type RequestAcceptedResponse = v.InferOutput<typeof RequestAcceptedResponseSchema>;

/** True for a URL a download link may have: `https:`, or `http:` on the local machine. */
export function isDownloadUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/**
 * Valibot schema for the response of `GET /requests/{id}`: status, for completed exports a
 * download link, and for erasures the number of deletion tasks the app made. `completed` says
 * that the app's own part is done: its automatic deletion ran and its tasks were sent. The link is an `https:` URL (`http:` only on the local machine, for
 * development): core hands it to the user's browser.
 */
export const RequestStatusResponseSchema = v.object({
  id: RequestIdSchema,
  kind: v.picklist(REQUEST_KINDS),
  status: v.picklist(REQUEST_STATUSES),
  completedAt: v.exactOptional(TimestampSchema),
  /**
   * For an erasure: the number of deletion tasks the app made for the request (protocol §7,
   * "Holdings and deletion"). Core completes the request only when it holds that many and all
   * are done. Absent means none.
   */
  tasks: v.exactOptional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
  download: v.exactOptional(
    v.object({
      url: v.pipe(
        v.string(),
        v.maxLength(2048),
        v.url(),
        v.check(isDownloadUrl, "Expected an https URL"),
      ),
      expiresAt: TimestampSchema,
    }),
  ),
});
/** Response body of `GET /requests/{id}`. */
export type RequestStatusResponse = v.InferOutput<typeof RequestStatusResponseSchema>;

/**
 * Valibot schema for the request of `POST /v1/requests/{id}/status`, which the app sends to core:
 * the document the app would answer `GET /requests/{id}` with. Its `id` is the ID under which the
 * app tracks the request; the path names core's.
 */
export const RequestStatusReportSchema = RequestStatusResponseSchema;
/** Request body of `POST /v1/requests/{id}/status`. */
export type RequestStatusReport = v.InferOutput<typeof RequestStatusReportSchema>;

/**
 * Valibot schema for the response of `POST /v1/requests/{id}/status`: the request as core now
 * holds it. `completedAt` is `null` until core has recorded the completion. An erasure the app
 * reported as completed stays `in_progress` while deletion tasks are open or missing
 * (`erasureProgress`); `openTasks` says how many are open.
 */
export const RequestStatusReportResponseSchema = v.object({
  id: RequestIdSchema,
  kind: v.picklist(REQUEST_KINDS),
  status: v.picklist(REQUEST_STATUSES),
  deadline: TimestampSchema,
  completedAt: v.nullable(TimestampSchema),
  openTasks: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
/** Response body of `POST /v1/requests/{id}/status`. */
export type RequestStatusReportResponse = v.InferOutput<typeof RequestStatusReportResponseSchema>;
