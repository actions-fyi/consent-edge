/**
 * Bodies of `POST /v1/events` (protocol §7).
 */
import * as v from "valibot";
import { EventSchema } from "../events.ts";
import { HashSchema } from "../hash.ts";

/** Most events in one batch. */
export const MAX_EVENTS_PER_BATCH = 500;

/** Valibot schema for the request body: events without `id`; the receiver computes the IDs. */
export const EventsBatchRequestSchema = v.strictObject({
  events: v.pipe(v.array(EventSchema), v.minLength(1), v.maxLength(MAX_EVENTS_PER_BATCH)),
});
/** Request body of `POST /v1/events`. */
export type EventsBatchRequest = v.InferOutput<typeof EventsBatchRequestSchema>;

/** Why an event of a batch was rejected although it is well-formed. */
export const EVENT_REJECTION_REASONS = [
  /** The subject, actor or purpose does not belong to the calling app. */
  "foreign_app",
  /** The purpose or document is not known for the app. */
  "unknown_purpose",
  /** The actor's authority does not cover the event type. */
  "missing_authority",
  /** The caller may not record events with this origin. */
  "origin_not_allowed",
  /** `occurredAt` is further in the future than the skew window allows. */
  "in_the_future",
] as const;

/** Valibot schema for the outcome of one event, in request order. */
export const EventResultSchema = v.variant("status", [
  v.object({ id: HashSchema, status: v.literal("stored") }),
  v.object({ id: HashSchema, status: v.literal("duplicate") }),
  v.object({
    id: HashSchema,
    status: v.literal("rejected"),
    reason: v.picklist(EVENT_REJECTION_REASONS),
  }),
]);
/** Outcome of one event of a batch. `duplicate` means the ID was already stored (idempotency). */
export type EventResult = v.InferOutput<typeof EventResultSchema>;

/**
 * Valibot schema for the response body: one result per event, in request order. A batch with a
 * malformed event is refused as a whole with a problem of type `invalid_event`.
 */
export const EventsBatchResponseSchema = v.object({ results: v.array(EventResultSchema) });
/** Response body of `POST /v1/events`. */
export type EventsBatchResponse = v.InferOutput<typeof EventsBatchResponseSchema>;
