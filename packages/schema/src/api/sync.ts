/**
 * Bodies of the synchronisation endpoints (protocol §9).
 */
import * as v from "valibot";
import { StoredEventSchema } from "../events.ts";
import { HashSchema } from "../hash.ts";
import { SubjectSchema } from "../identifiers.ts";
import { BUCKET_COUNT } from "../sync.ts";

/** Valibot schema for the response of `GET /v1/sync/root`: the root and the 256 bucket digests. */
export const SyncRootResponseSchema = v.object({
  root: HashSchema,
  buckets: v.pipe(v.array(HashSchema), v.length(BUCKET_COUNT)),
});
/** Response body of `GET /v1/sync/root`. */
export type SyncRootResponse = v.InferOutput<typeof SyncRootResponseSchema>;

/** Valibot schema for the `{n}` path parameter of `GET /v1/sync/buckets/{n}`: `0` to `255`. */
export const BucketParamSchema = v.pipe(
  v.string(),
  v.regex(/^(?:0|[1-9]\d{0,2})$/),
  v.transform(Number),
  v.maxValue(BUCKET_COUNT - 1),
);

/** Valibot schema for a subject with its digest. */
export const SubjectDigestSchema = v.object({ subject: SubjectSchema, digest: HashSchema });

/** Valibot schema for the response of `GET /v1/sync/buckets/{n}`: subjects sorted by ID. */
export const SyncBucketResponseSchema = v.object({
  bucket: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(BUCKET_COUNT - 1)),
  digest: HashSchema,
  subjects: v.array(SubjectDigestSchema),
});
/** Response body of `GET /v1/sync/buckets/{n}`. */
export type SyncBucketResponse = v.InferOutput<typeof SyncBucketResponseSchema>;

/**
 * Valibot schema for the response of `GET /v1/subjects/{subject}/events`: all events of the
 * subject with their IDs, ordered by `occurredAt`, then `id`.
 */
export const SubjectEventsResponseSchema = v.object({
  subject: SubjectSchema,
  digest: HashSchema,
  events: v.array(StoredEventSchema),
});
/** Response body of `GET /v1/subjects/{subject}/events`. */
export type SubjectEventsResponse = v.InferOutput<typeof SubjectEventsResponseSchema>;
