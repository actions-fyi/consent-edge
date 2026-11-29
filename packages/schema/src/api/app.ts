/**
 * Bodies of the endpoints the app implements (protocol §10, "Endpoints the app implements").
 * Core calls them with a signed request (`signRequest`).
 */
import * as v from "valibot";
import { RequestIdSchema } from "../events.ts";
import { PurposeIdSchema, SubjectSchema } from "../identifiers.ts";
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
 * Valibot schema for the request of `POST /erase`: like an export, with an optional `purpose` to
 * erase only the data stored for that purpose.
 */
export const EraseRequestSchema = v.strictObject({
  request: RequestIdSchema,
  subject: SubjectSchema,
  purpose: v.exactOptional(PurposeIdSchema),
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

/**
 * Valibot schema for the response of `GET /requests/{id}`: status, and for completed exports a
 * download link.
 */
export const RequestStatusResponseSchema = v.object({
  id: RequestIdSchema,
  kind: v.picklist(REQUEST_KINDS),
  status: v.picklist(REQUEST_STATUSES),
  completedAt: v.exactOptional(TimestampSchema),
  download: v.exactOptional(
    v.object({ url: v.pipe(v.string(), v.url()), expiresAt: TimestampSchema }),
  ),
});
/** Response body of `GET /requests/{id}`. */
export type RequestStatusResponse = v.InferOutput<typeof RequestStatusResponseSchema>;
